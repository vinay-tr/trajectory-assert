# Security

Report vulnerabilities privately through [GitHub's advisory form](https://github.com/vinay-tr/trajectory-assert/security/advisories/new), not in a public issue.

In scope: a crafted log or rules file that makes the tool run code, write files, or print a secret that `no-secrets-in-output` recognises; and a log that contains a violation but passes for a reason not listed in the README's gotchas.

Out of scope: slow regexes in your own rules file, and an agent hiding what it does inside a script it runs. The tool reads logs. It is not a sandbox.

The tool makes no network calls and writes no files. Only the latest release gets fixes.
