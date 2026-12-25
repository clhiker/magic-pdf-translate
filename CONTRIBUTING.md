# Contributing

1. Fork or clone this repository.
2. Install dependencies with `npm ci`.
3. Before opening a pull request, run all local checks:

   ```bash
   npm run lint
   npm run check-types
   npm test
   npm run package
   ```

4. Keep commit messages in [Conventional Commits](https://www.conventionalcommits.org/) format (`feat: ...`, `fix: ...`, `docs: ...`).
5. Never commit API keys, `.env` files, or locally generated `dist/markdown-preview-config.js`.

Bundled PDF.js files under `lib/` are vendored prebuilt assets; do not hand-edit them.
