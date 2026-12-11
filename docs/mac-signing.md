# Signing the Mac app (no Mac needed)

GitHub builds the Mac app on its own cloud Macs (`.github/workflows/build-apps.yml`).
With the five secrets below, it signs the app with your Developer ID and has Apple
notarize it, so it opens on any Mac with no warnings. You only do this once
(the certificate lasts 5 years).

Everything here runs on Windows in PowerShell. `openssl` comes with Git for Windows.

> **Keep these files private.** Make them in a folder outside the project, never
> commit them, and keep a backup of `key.pem` and `cert.p12` somewhere safe.

## 1. Make a private key and a certificate request

```powershell
mkdir $HOME\mac-signing; cd $HOME\mac-signing
$openssl = "C:\Program Files\Git\usr\bin\openssl.exe"
& $openssl genrsa -out key.pem 2048
& $openssl req -new -key key.pem -out request.csr -subj "/CN=Party Games/C=US"
```

## 2. Get a Developer ID certificate from Apple

1. Go to https://developer.apple.com/account/resources/certificates/list and click **+**.
2. Choose **Developer ID Application** (only the account holder can make this one), then the **G2 Sub-CA**.
3. Upload `request.csr`, then download the certificate (`developerID_application.cer`) into the same folder.
4. Download Apple's intermediate certificate into the same folder:
   https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer

## 3. Bundle them into one file (`cert.p12`)

It asks you to choose a password; remember it for step 5.

```powershell
& $openssl x509 -inform DER -in developerID_application.cer -out cert.pem
& $openssl x509 -inform DER -in DeveloperIDG2CA.cer -out ca.pem
& $openssl pkcs12 -export -legacy -inkey key.pem -in cert.pem -certfile ca.pem -out cert.p12
```

## 4. Make an App Store Connect API key (for notarizing)

1. Go to https://appstoreconnect.apple.com/access/integrations/api → **Team Keys** → **+**.
2. Name it "Party Games notarize", role **Developer**, and generate it.
3. Download the `.p8` file into the folder (Apple only lets you download it once).
4. Note the **Key ID** (in the list) and the **Issuer ID** (above the list).

## 5. Give them to GitHub as secrets

Run these in the same folder. The password and IDs are asked for, so they don't
end up in your command history.

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\cert.p12")) | gh secret set MAC_CERT_P12_BASE64 --repo BekMJ/party-games
gh secret set MAC_CERT_PASSWORD --repo BekMJ/party-games
Get-Content (Get-ChildItem AuthKey_*.p8).FullName -Raw | gh secret set APPLE_API_KEY_P8 --repo BekMJ/party-games
gh secret set APPLE_API_KEY_ID --repo BekMJ/party-games
gh secret set APPLE_API_ISSUER --repo BekMJ/party-games
```

## 6. Build a signed release

Push a new version tag; GitHub builds both apps and attaches them to the release:

```powershell
git tag v1.1.0
git push origin v1.1.0
```

Or open the repo's **Actions** tab → **Build desktop apps** → **Run workflow** for a test build
(the files are on the run's page instead of a release). The Mac step's log says
"Signing with your Developer ID and notarizing with Apple" when the secrets are working.
