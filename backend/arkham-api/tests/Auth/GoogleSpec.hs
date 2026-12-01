module Auth.GoogleSpec where

import Auth.Google
import Data.Aeson (Result (..), Value, fromJSON, object, (.=))
import Data.Set qualified as Set
import Data.Text (Text)
import Prelude
import Settings (GoogleTrial (..), validGoogleOrigin)
import Test.Hspec

spec :: Spec
spec = describe "private Google trial" do
  it "accepts the exact allowlisted address and preserves Google's stable subject" do
    result (claims "Invited@GMAIL.test" True (Just "example.test") "nonce" "client")
      `shouldBe` Just ("stable-subject", "invited@gmail.test")

  it "rejects a verified address that is not allowlisted" do
    result (claims "other@gmail.test" True (Just "example.test") "nonce" "client") `shouldBe` Nothing

  it "rejects an unverified address or a non-authoritative mailbox" do
    result (claims "invited@gmail.test" False (Just "example.test") "nonce" "client") `shouldBe` Nothing
    result (claims "invited@gmail.test" True Nothing "nonce" "client") `shouldBe` Nothing

  it "rejects a token bound to another code flow or OAuth client" do
    result (claims "invited@gmail.test" True (Just "example.test") "other" "client") `shouldBe` Nothing
    result (claims "invited@gmail.test" True (Just "example.test") "nonce" "other-client") `shouldBe` Nothing

  it "requires a fixed HTTPS origin except for loopback development" do
    validGoogleOrigin "https://trial.example.test" `shouldBe` True
    validGoogleOrigin "http://localhost:8080" `shouldBe` True
    validGoogleOrigin "http://trial.example.test" `shouldBe` False
    validGoogleOrigin "https://trial.example.test/path" `shouldBe` False

result :: Value -> Maybe (Text, Text)
result value = case fromJSON value of
  Error _ -> Nothing
  Success parsed ->
    (\identity -> (identitySubject identity, identityEmail identity))
      <$> approvedIdentity trial (Pending "state" "nonce" "verifier") "client" parsed
 where
  trial =
    GoogleTrial "https://trial.example.test" "client" "test-client-secret" "test-session-secret" $
      Set.singleton "invited@gmail.test"

claims :: Text -> Bool -> Maybe Text -> Text -> Text -> Value
claims email verified hd nonce audience = object
  [ "iss" .= ("https://accounts.google.com" :: Text)
  , "aud" .= audience
  , "exp" .= (2000000200 :: Int)
  , "iat" .= (2000000000 :: Int)
  , "sub" .= ("stable-subject" :: Text)
  , "email" .= email
  , "email_verified" .= verified
  , "hd" .= hd
  , "nonce" .= nonce
  ]
