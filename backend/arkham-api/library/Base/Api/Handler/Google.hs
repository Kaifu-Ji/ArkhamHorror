module Base.Api.Handler.Google where

import Auth.Google qualified as Google
import Auth.JWT qualified as JWT
import Control.Monad.Logger (logWarnN)
import Crypto.Hash.SHA256 qualified as SHA256
import Data.Aeson (Result (..), fromJSON, object, (.=))
import Data.ByteString.Base16 qualified as B16
import Data.Text qualified as T
import Database.Persist.Sql (Single (..), rawSql)
import Import hiding (get)

getApiAuthGoogleStartR :: Handler ()
getApiAuthGoogleStartR = do
  trial <- getGoogleTrial
  pending <- liftIO Google.newPending
  let lifetime = 600
  cookie <- liftIO $ JWT.jsonToExpiringToken (googleSessionSecret trial) (fromIntegral lifetime) $ toJSON pending
  setTrialCookie trial (Google.pendingCookieName trial) lifetime cookie
  redirect $ Google.authorizeUrl trial pending

getApiAuthGoogleCallbackR :: Handler ()
getApiAuthGoogleCallbackR = do
  trial <- getGoogleTrial
  addHeader "Referrer-Policy" "no-referrer"
  flow <- lookupCookie $ Google.pendingCookieName trial
  setTrialCookie trial (Google.pendingCookieName trial) 0 ""
  pending <- liftIO $ fmap join $ traverse (JWT.tokenToJson $ googleSessionSecret trial) flow
  state <- lookupGetParam "state"
  code <- lookupGetParam "code"
  case (fromJSON <$> pending, state, code) of
    (Just (Success login), Just returnedState, Just returnedCode)
      | googleStateMatches login returnedState && not (T.null returnedCode) -> do
          manager <- getsApp appHttpManager
          identity <- liftIO $ Google.verifyLogin manager trial login returnedCode
          case identity of
            Left Google.UpstreamFailure -> do
              logWarnN "Google trial sign-in: token exchange or key fetch failed"
              failedSignIn
            Left Google.RejectedIdentity -> failedSignIn
            Right approved -> do
              account <- findOrCreateGoogleAccount approved
              case account of
                Nothing -> failedSignIn
                Just entity@(Entity userId _) -> do
                  admitToSession SignedIn entity
                  let lifetime = 12 * 60 * 60
                  session <- liftIO $ JWT.jsonToExpiringToken (googleSessionSecret trial) (fromIntegral lifetime) $
                    object ["trialUser" .= userId, "trialEmail" .= Google.identityEmail approved]
                  setTrialCookie trial (Google.sessionCookieName trial) lifetime session
                  redirect ("/#/" :: Text)
    _ -> failedSignIn
 where
  failedSignIn = redirect ("/#/sign-in?google=denied" :: Text)
  googleStateMatches login returnedState = returnedState == Google.pendingState login

postApiV1GoogleLogoutR :: Handler Value
postApiV1GoogleLogoutR = do
  trial <- getGoogleTrial
  setTrialCookie trial (Google.sessionCookieName trial) 0 ""
  setTrialCookie trial (Google.pendingCookieName trial) 0 ""
  pure $ object ["signedOut" .= True]

getApiV1GoogleSessionR :: Handler Value
getApiV1GoogleSessionR = do
  _ <- getGoogleTrial
  _ <- getRequestUserId
  pure $ object ["signedIn" .= True]

getGoogleTrial :: Handler GoogleTrial
getGoogleTrial = getsApp (appGoogleTrial . appSettings) >>= maybe notFound pure

setTrialCookie :: GoogleTrial -> Text -> Int -> Text -> Handler ()
setTrialCookie trial name maxAge value =
  addHeader "Set-Cookie" $
    name <> "=" <> value <> "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" <> tshow maxAge
      <> if Google.secureCookies trial then "; Secure" else ""

-- Only a previously bound Google sub identifies an existing user. A local
-- account with the same email is never linked or given a Google session.
findOrCreateGoogleAccount :: Google.Identity -> Handler (Maybe (Entity User))
findOrCreateGoogleAccount identity = runDB do
  let subject = Google.identitySubject identity
      username = "google-" <> T.take 24 (decodeUtf8 $ B16.encode $ SHA256.hash $ encodeUtf8 subject)
      email = Google.identityEmail identity
      bySubject = rawSql "SELECT id FROM users WHERE google_subject = ?" [toPersistValue subject]
  existing <- bySubject
  rows <- case existing of
    [] -> do
      inserted <- rawSql
        "INSERT INTO users (username, email, password_digest, google_subject) \
        \VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id"
        [toPersistValue username, toPersistValue email, toPersistValue disabledPasswordDigest, toPersistValue subject]
      if null inserted then bySubject else pure inserted
    _ -> pure existing
  traverse (\(Single userId) -> getEntity404 userId) $ headMay rows
