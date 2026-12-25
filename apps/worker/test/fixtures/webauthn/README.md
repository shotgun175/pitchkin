# Passkey answers

What Chromium's virtual authenticator answered to a page on `http://localhost:5173`, for the relying party `localhost`. Each file holds the challenge that was asked and the browser's answer to it, as the app sends it. The Worker's tests check them, so that the library is tried on what a real browser makes.

| File                             | What it is                                                |
| -------------------------------- | --------------------------------------------------------- |
| `registration-8.json`            | A new passkey with an Ed25519 key                         |
| `registration-7.json`            | A new passkey with an ES256 key                           |
| `registration-257.json`          | A new passkey with an RS256 key                           |
| `signin-1.json`, `signin-2.json` | Two sign-ins, one after the other, with the ES256 passkey |

Chromium counts the registration too: it carries count 1, and the sign-ins carry counts 2 and 3.

The passkeys were made for this and thrown away with the browser. The files hold public keys, random ids and signatures, and nothing of a person.

To record them again, with nothing else on port 5173:

```sh
npx playwright install chromium
node scripts/capture-webauthn.mjs
```

It starts one headless Chromium, writes the five files and stops. Every value changes each time, so record all five together.
