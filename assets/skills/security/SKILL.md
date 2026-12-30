---
name: security
description: Check code for vulnerabilities an attacker could use.
---

# Security review

1. Set the scope: the pending diff, or the files or feature the user names.
2. List where untrusted input enters: requests, files, environment, messages, dependencies, model output.
3. Follow each input to where it is used. Check for injection into SQL, shells, HTML and file paths, missing authorization on each action, unsafe deserialization, requests to addresses the attacker picks, weak or missing cryptography, secrets in code or logs, and unsafe defaults.
4. For each candidate, write the exact steps an attacker would take. Drop it if you cannot.

Report severity, `path:line`, the attack steps, and the smallest fix. Never print a secret you find: give its location and advise replacing it.
