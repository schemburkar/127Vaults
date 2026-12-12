# Product work index

Windows/Linux server,
web/PWA, desktop, CLI, extension and admin-management paths are implemented to
varying degrees; wider platform and security acceptance remains open. Source or
license publication is not a supported-release decision.

The [cross-product user experience backlog](user-experience-backlog.md)
covers Desktop, CLI, the extension, server, public website, Manage and Admin.
It tracks customer workflows separately from broader release readiness.

These six component backlogs track current work. Each row has an ID, state,
priority and acceptance condition; record evidence before marking a row Done.
Older task prompts and dated in-progress summaries are archived privately rather
than maintained as competing queues. The [priority review](backlog-priorities.md)
records the intended cut; [release readiness](../release/beta-readiness.md) defines
whether the product may ship.

| Component | Backlog |
| --- | --- |
| Public site | [Public site](public-site-backlog.md) |
| Web | [Web](web-backlog.md) |
| Browser extension | [Extension](extension-backlog.md) |
| CLI | [CLI](cli-backlog.md) |
| Desktop | [Desktop](desktop-backlog.md) |
| Server | [Server](server-backlog.md) |

Behavior references include the [API contract](../architecture/api-v1-contract.md),
[ADRs](../adr/README.md), [PWA behavior](pwa.md), and [CLI guide](cli-mvp.md).
Narrow fixture or installed-client checks do not close wider acceptance gates.
The CLI walkthrough uses the default JSON output; an opt-in table view and index
filters are documented in the [CLI guide](cli-mvp.md#browse-from-a-terminal).
