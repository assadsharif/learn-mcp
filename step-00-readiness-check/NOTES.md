# Step 00: Readiness check

Done when I have passed all the 7 checks and documented them here.

## Tool versions (5 December 2026)

- Node.js v24.23.0 LTS (Claude switched it from v25.6.1 at my request, using the official nodejs.org installer)
- npm 11.21.1
- git 2.52.0.windows.1
- wrangler 4.171.0 (through npx)

## Results

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pending: I commit this file, tag `step-00-done` and push in GitHub Desktop | |
| 2. The terminal | Yes, with help: I ran the commands and saw the variable vanish in a new window; Claude explained why | To read: 14.7 "Where does the key go?" |
| 3. Reading TypeScript | Not yet | To read: 13.1, 13.3, 13.6, 14.2, 14.4, 14.5, 14.8, 14.9 (TypeScript parts), then retest on a new function |
| 4. HTTP, JSON and APIs | Yes | |
| 5. SQL basics | Not yet (skipped for now) | To read: 19.2, 19.3, then retest |
| 6. Keeping secrets safe | Yes | |
| 7. Working with Claude in a Claude project | Yes | Installed the mcp-server-dev plugin; build-mcp-server recommended a remote server over Streamable HTTP; checked Claude's permissions and accounts |

## Who did what

- I forked and cloned the repo, ran the terminal, curl and secrets checks, and answered the checks myself.
- Claude ran the tool version checks and switched Node from 25 to 24 LTS.
- Claude added a git-ignored `.claude/settings.local.json` (excluded via `.git/info/exclude`) that blocks git push, commit and tag, gh PR commands and wrangler deploy, and asks before wrangler secret, neonctl and stripe commands.
- Claude wrote this NOTES.md from my results. I review, commit, tag and push it myself.

## Reflection

<!-- Write these three lines yourself, in your own words, before you commit. -->
- What I learned: I have learned to read typescrpt, call the API's and terminal commands.
- What was hard and how I got past it: yes, typescript is the hard part for me, becuase I am not familair like Python.
- What I will learn next on my own: I will learn typescript lessons.
