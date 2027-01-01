# Changelog

All notable changes to this project are documented here, derived from the
project's merged pull request and release-tag history.

## v0.1.2 — 2026-06-25

- ci: add truthful-attribution-gate in WARN (advisory) mode (#19)
- ci: adopt the reusable extension->host IoC conformance gate (org-wide rollout) (#20)
- ci: tag-driven GitHub release on v* (#21)
- ci: adopt secret-scan-gate (#22)
- Gate Gmail connect button on Google OAuth config state (#23)

## v0.1.1 — 2026-06-13

- test: re-ground dev-recipient-override onto the deps slot (#15)
- ci(release): grant contents: write + pin reusable workflow to .github HEAD (#16)
- ci: repin reusable release workflow (immutable-safe decoration + corrected build-input provisioning) (#17)
- release: gmail-connector v0.1.1 (republish on corrected serverEntry build pipeline) (#18)

## v0.1.0 — 2026-06-03

- Initial release.

## Unreleased

- Fixed: a refused send keeps the HTTP status of the failed call, so the email connector again answers that no email was sent.
- Changed: two text helpers of the send no longer use a regular expression that is slow on some inputs; their results are the same.
- Fixed: a failed send now says whether the email may be out. A failure before the send request, and a request that Gmail refused, say that nothing was sent (error code `tool_error`). Without a clear answer from Gmail the error says to check the Sent folder before sending again.
- Removed: the tools `gmail_email_send` and `gmail_email_find_reply`. Agents and clients send and look for answers through the tools of the email connector (`email_send`, `email_replies_check`), so that every email goes one way. An answer from those tools says whether and when; it no longer returns the subject, the snippet or the message ids.
- Fixed: an email that Gmail accepted is reported as sent also when its Message-ID cannot be read afterwards. Before, the send was reported as an error although the email had left.
- Fixed: the list of verified send-as addresses is refreshed again. Gmail was asked at an address that it does not have. An answer that does not fit is refused, and the stored addresses stay.
- Changed: `cinatra/logo.svg` is now the current multi-colour Gmail mark.
- ci: adopt source-leak-gate (#1)
- ci: adopt source-leak-gate (#2)
- chore: add .gitignore (#3)
- ci: adopt org gates — SHA-pin all uses: refs, bump leak-gate to v0.1.0, add actions-pinned + gitignore gate callers (#4)
- chore: keep internal planning notes untracked (#5)
- Self-register at serverEntry activation: host deps via capability services, email-send provider, nango post-save alias hook (#6)
- Contribute send-as addresses to the chat via the chat-user-context capability (#7)
- chore: npm files allowlist + git-archive export-ignore (packaging hygiene) (#8)
- chore: drop the empty src/__tests__/ dir entry from source archives (#9)
- ci: adopt the org ui-design-system gate (#10)
- chore: Configure Renovate (#11)
- Resolve the nango-system surface directly (#13)
- feat: register email-sender-identities + declare the email_send facade primitive (#14)
- docs(readme): expand README to the org standard (#24) (#25)
- ci(ui-gate): ramp raw-JSX block to error (#26)
- ci: adopt source-leak-gate (#27)
- ci: adopt source-leak-gate (#28)
- docs(readme): conform to extension-kind-gate strict format (#29)
- ci(ui-gate): re-vendor preset with Block-C (dynamic-import ban) + bump pin to v0.1.1 (#30)
- chore: strip private engineering-tracker refs from public source (#31)
- chore: strip private tracker references from workflow comments (#34)
- ci(release): pin reusable-extension-release to gated v0.1.1 (release-approval wall) (#35)
- chore: add cinatra.vendor connector provenance metadata (#36)
- fix(mcp): bind Gmail send/reply identity to the trusted session actor (#37)
- chore(deps): declare cinatra.consumes for closure-gate enrollment (#38)
- fix(send): a mail can be sent from the mailbox's own address when it differs from the person's Cinatra login
- fix(send): the addresses a mailbox can send from are read from Gmail at each question and hold only those that Gmail sends from
