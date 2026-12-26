# Third-party notices

Pitchkin's own code is under the MIT license in [LICENSE](LICENSE). This file names the parts of this repository that are not (the name and icon, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), which is under CC BY-SA 4.0), and what Pitchkin takes from others.

## The Pitchkin name and icon

The name Pitchkin, the files under [assets/icon/](assets/icon/) and the pictures made from them under [apps/web/static/icons/](apps/web/static/icons/) are not covered by the MIT license. All rights are reserved: you may use them only to build and run Pitchkin as published, not for other projects or forks. The terms are in [assets/icon/LICENSE](assets/icon/LICENSE), and [REUSE.toml](REUSE.toml) records the exception for license tools.

## Font

Bricolage Grotesque, Copyright 2022 The Bricolage Grotesque Project Authors (https://github.com/ateliertriay/bricolage), is used for headings and amounts under the SIL Open Font License 1.1. The app ships two of the variable font files of the npm package `@fontsource-variable/bricolage-grotesque`, `latin` and `latin-ext`, unchanged. The license text ships with the app as `/fonts/OFL.txt` ([apps/web/static/fonts/OFL.txt](apps/web/static/fonts/OFL.txt)).

## Packages that ship

Every build of the app holds `/licenses.txt`, which `scripts/licenses-txt.mjs` writes from the license and NOTICE texts of every package whose code ships to phones or in the Worker. A package without a license text stops the build. The app's About screen will link the file, and it will name Tesseract.js and its language data once they ship.

## Texts

- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) is adapted from the Contributor Covenant 3.0, licensed under CC BY-SA 4.0; its attribution is at the end of that file.
- Contributions are certified with the Developer Certificate of Origin 1.1 (https://developercertificate.org/), which [CONTRIBUTING.md](CONTRIBUTING.md) explains.

## Adapted code

None yet. Code adapted from another project starts with the header line

    Adapted from <project> at <commit URL>, MIT; see THIRD_PARTY_NOTICES.md

and gets an entry here in this form:

    ### <Project name>
    - Source: <commit URL>
    - License: MIT
    - Files: <paths in this repository>
    - Notice: <the project's copyright line and license text, exactly as published>
