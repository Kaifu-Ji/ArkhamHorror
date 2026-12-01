{-# LANGUAGE PackageImports #-}
module Handler.Health (
  getHealthR,
  getErrorR,
) where

import Import
import "bugsnag-hs" Network.Bugsnag (exception_message, defaultException)

getHealthR :: Handler ()
getHealthR = do
  privateTrial <- isJust <$> getsApp (appGoogleTrial . appSettings)
  addHeader "Cache-Control" "no-store"
  addHeader "X-Arkham-Login-Mode" $ if privateTrial then "google" else "password"

getErrorR :: Handler ()
getErrorR = bugsnag $ defaultException
  { exception_message = Just "This is an error message"
  }
