# Contributing to Orbis

Thanks for helping. Bug reports, fixes, documentation and new features are all welcome.

## Before you start

- **Bugs:** search the [issues](https://github.com/neputertech/orbis/issues) first. If yours is new, open one with the bug template.
- **Features:** open an issue to discuss larger changes before writing code, so we can agree on the approach.
- **Security problems:** don't open a public issue. See [SECURITY.md](SECURITY.md).

## Set up

Follow [Build from source](README.md#build-from-source) in the README. You need Windows 10/11 x64 and Node.js 24 or newer.

## Make a change

1. Fork the repository and create a branch from `main`, for example `fix/proxy-import` or `feat/profile-groups`.
2. Keep each pull request focused on one change.
3. Add or update tests in `tests/` for behavior changes.
4. Run the checks before you push:

   ```powershell
   npm run build
   npm test
   ```

   For UI changes, also run `npm run test:desktop` and add a screenshot to the pull request.
5. Update the docs (`README.md`, `docs/`) and add a line to `CHANGELOG.md` under an **Unreleased** heading.
6. Open a pull request against `main` and fill in the template.

## Guidelines

- **Privacy first.** Orbis handles cookies, passwords and proxy credentials. Never log secrets, never send user data anywhere the user didn't configure, and keep new network services bound to `127.0.0.1` and authenticated.
- **No test data from real people.** Use `example.com`, documentation IP ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`) and obviously fake credentials in tests and screenshots.
- **Third-party code.** Only add dependencies or engine builds with licenses compatible with AGPL-3.0, and record them in `THIRD_PARTY_NOTICES.md`. Don't submit code copied from proprietary products.
- **Be honest about detection.** Don't describe a feature as undetectable. Document what is native and what is emulated in `docs/PROFILE-COVERAGE.md`.

## License

By contributing, you agree that your contribution is licensed under the [AGPL-3.0](LICENSE), the same license as the project.
