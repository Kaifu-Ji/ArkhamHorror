module Auth.Google where

import Control.Lens ((&), (.~), (^.))
import Crypto.Hash.SHA256 qualified as SHA256
import Crypto.JWT qualified as JWT
import Crypto.Random (getRandomBytes)
import Data.Aeson
import Data.ByteString.Base64.URL qualified as B64
import Data.Set qualified as Set
import Data.Text qualified as T
import Network.HTTP.Conduit qualified as HTTP
import Network.HTTP.Types (renderSimpleQuery, status200)
import Relude hiding (Identity, (&))
import Settings (GoogleTrial (..), googleRedirectUri, normalizeGoogleEmail)
import UnliftIO.Exception (try)

data Pending = Pending
  { pendingState :: Text
  , pendingNonce :: Text
  , pendingVerifier :: Text
  }
  deriving stock Generic
  deriving anyclass (FromJSON, ToJSON)

newPending :: IO Pending
newPending = Pending <$> randomValue <*> randomValue <*> randomValue
 where
  randomValue = decodeUtf8 . B64.encodeUnpadded <$> getRandomBytes 32

authorizeUrl :: GoogleTrial -> Pending -> Text
authorizeUrl trial pending =
  "https://accounts.google.com/o/oauth2/v2/auth"
    <> decodeUtf8
      ( renderSimpleQuery True
          [ ("client_id", encodeUtf8 $ googleClientId trial)
          , ("redirect_uri", encodeUtf8 $ googleRedirectUri trial)
          , ("response_type", "code")
          , ("scope", "openid email")
          , ("state", encodeUtf8 $ pendingState pending)
          , ("nonce", encodeUtf8 $ pendingNonce pending)
          , ("code_challenge", B64.encodeUnpadded $ SHA256.hash $ encodeUtf8 $ pendingVerifier pending)
          , ("code_challenge_method", "S256")
          , ("prompt", "select_account")
          ]
      )

newtype TokenResponse = TokenResponse Text

instance FromJSON TokenResponse where
  parseJSON = withObject "Google token response" $ \o -> TokenResponse <$> o .: "id_token"

data GoogleClaims = GoogleClaims
  { standardClaims :: JWT.ClaimsSet
  , googleSubject :: Text
  , claimedEmail :: Text
  , emailVerified :: Bool
  , hostedDomain :: Maybe Text
  , authorizedParty :: Maybe Text
  , claimedNonce :: Text
  }

instance JWT.HasClaimsSet GoogleClaims where
  claimsSet f claims = (\standard -> claims {standardClaims = standard}) <$> f (standardClaims claims)

instance FromJSON GoogleClaims where
  parseJSON = withObject "Google ID token" $ \o ->
    GoogleClaims
      <$> parseJSON (Object o)
      <*> o .: "sub"
      <*> o .: "email"
      <*> o .: "email_verified"
      <*> o .:? "hd"
      <*> o .:? "azp"
      <*> o .: "nonce"

data Identity = Identity
  { identitySubject :: Text
  , identityEmail :: Text
  }

data GoogleFailure = UpstreamFailure | RejectedIdentity

verifyLogin :: HTTP.Manager -> GoogleTrial -> Pending -> Text -> IO (Either GoogleFailure Identity)
verifyLogin manager trial pending code = do
  tokenRequest <- HTTP.parseRequest "https://oauth2.googleapis.com/token"
  token <- fetchJson manager $ HTTP.urlEncodedBody
    [ ("grant_type", "authorization_code")
    , ("code", encodeUtf8 code)
    , ("client_id", encodeUtf8 $ googleClientId trial)
    , ("client_secret", encodeUtf8 $ googleClientSecret trial)
    , ("redirect_uri", encodeUtf8 $ googleRedirectUri trial)
    , ("code_verifier", encodeUtf8 $ pendingVerifier pending)
    ] tokenRequest
  case token of
    Left failure -> pure $ Left failure
    Right (TokenResponse idToken) -> do
      keyRequest <- HTTP.parseRequest "https://www.googleapis.com/oauth2/v3/certs"
      keys <- fetchJson manager keyRequest
      case keys of
        Left failure -> pure $ Left failure
        Right jwks -> verifyIdentity trial pending jwks idToken

fetchJson :: FromJSON a => HTTP.Manager -> HTTP.Request -> IO (Either GoogleFailure a)
fetchJson manager request = do
  response <- try $ HTTP.httpLbs
    (request {HTTP.redirectCount = 0, HTTP.responseTimeout = HTTP.responseTimeoutMicro 10000000}) manager
  pure $ case response of
    Left (_ :: HTTP.HttpException) -> Left UpstreamFailure
    Right res
      | HTTP.responseStatus res == status200 -> maybe (Left UpstreamFailure) Right $ decode $ HTTP.responseBody res
      | otherwise -> Left UpstreamFailure

verifyIdentity :: GoogleTrial -> Pending -> JWT.JWKSet -> Text -> IO (Either GoogleFailure Identity)
verifyIdentity trial pending jwks idToken = case fromJSON (String $ googleClientId trial) of
  Error _ -> pure $ Left RejectedIdentity
  Success clientId -> do
    let settings = JWT.defaultJWTValidationSettings (== clientId) & JWT.algorithms .~ Set.singleton JWT.RS256
    verified <- JWT.runJOSE do
      signed <- JWT.decodeCompact $ encodeUtf8 idToken
      JWT.verifyJWT settings jwks (signed :: JWT.SignedJWT)
    pure $ case verified of
      Left (_ :: JWT.JWTError) -> Left RejectedIdentity
      Right claims -> maybe (Left RejectedIdentity) Right $ approvedIdentity trial pending clientId claims

approvedIdentity :: GoogleTrial -> Pending -> JWT.StringOrURI -> GoogleClaims -> Maybe Identity
approvedIdentity trial pending clientId claims = do
  let standard = standardClaims claims
      email = normalizeGoogleEmail $ claimedEmail claims
  issuer <- standard ^. JWT.claimIss
  guard $ issuer == "https://accounts.google.com" || issuer == "accounts.google.com"
  guard $ standard ^. JWT.claimAud == Just (JWT.Audience [clientId])
  guard $ isJust (standard ^. JWT.claimExp) && isJust (standard ^. JWT.claimIat)
  guard $ maybe True (== googleClientId trial) (authorizedParty claims)
  guard $ claimedNonce claims == pendingNonce pending
  guard $ not $ T.null $ googleSubject claims
  -- Google is not authoritative for an ordinary external mailbox, even when email_verified is true.
  guard $ emailVerified claims
    && ("@gmail.com" `T.isSuffixOf` email || maybe False (not . T.null) (hostedDomain claims))
    && Set.member email (googleAllowedEmails trial)
  pure $ Identity (googleSubject claims) email

sessionCookieName, pendingCookieName :: GoogleTrial -> Text
sessionCookieName trial = cookiePrefix trial <> "arkham-google"
pendingCookieName trial = cookiePrefix trial <> "arkham-google-flow"

cookiePrefix :: GoogleTrial -> Text
cookiePrefix trial
  | secureCookies trial = "__Host-"
  | otherwise = ""

secureCookies :: GoogleTrial -> Bool
secureCookies = T.isPrefixOf "https://" . googleOrigin
