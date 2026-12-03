# Security policy

Orbis stores browser sessions, cookies, saved account credentials and proxy credentials, and it can run local services (REST API, Dolphin{anty}-compatible API, MCP server and sync server). We take vulnerabilities in these areas seriously.

## Supported versions

Security fixes go into the latest release. Please update before you report.

## Report a vulnerability

**Don't open a public issue.** Report privately through GitHub:

1. Go to the [Security tab](https://github.com/neputertech/orbis/security) of this repository.
2. Choose **Report a vulnerability**.

Include the Orbis version, your Windows version, the steps to reproduce and the impact. A proof of concept helps.

We aim to reply within 5 working days and to agree on a disclosure date with you. We credit reporters in the release notes unless you prefer not to be named.

## In scope

- Reading or changing profile data, credentials or cookies without the user's action
- Bypassing authentication on the local API, MCP server or sync server, or reaching them from another machine or a website
- Weaknesses in sync encryption or in how secrets are stored
- Code execution through imported files (profiles, extensions, scenarios, cookies)

Detection of Orbis fingerprints by websites is a limitation, not a security vulnerability. Report it as a normal issue.
