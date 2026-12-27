# Pull request media

Follow [CONTRIBUTING.md](CONTRIBUTING.md) when opening or updating a pull request.

- For every user-visible UI change, include screenshots in the PR description showing the affected states. Use before-and-after screenshots when the comparison helps reviewers.
- Also include a short video for every multi-step flow and whenever screenshots alone cannot show the behavior, such as an animation, gesture, timing change or audio effect. Show the interaction from the starting state through the result.
- Capture the current build using fictional data. Review the media for private information, give screenshots descriptive alt text and verify that reviewers can open the media.

For desktop screenshots, run `UI_CAPTURE=1 pnpm --filter klein test:ui` on Linux with the [isolated UI harness](apps/klein/test/ui/README.md).
