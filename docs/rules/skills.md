# Bundled skills

Read this before you touch the official `daedalus` skill or anything under
`src-tauri/assets/skills/`.

- The official `daedalus` skill (formerly `daedalus-orchestrate`) is developed in
  [`Arquim4go/daedalus-orchestrate-skill`](https://github.com/Arquim4go/daedalus). Change it
  there and push.
- Then run `npm run skill:sync` (or `npm run skill:sync -- --from <checkout>`). It vendors
  `skills/daedalus/` into `src-tauri/assets/skills/daedalus/` and rewrites the version and file list in
  `src-tauri/src/plugins/skills.rs`.
- **Never edit the vendored folder here.**
- Official skills are listed in `BUNDLED_SKILLS` and install globally or into a project
  (`.claude/skills`, `.agents/skills`).
