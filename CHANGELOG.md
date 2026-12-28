# Changelog

All notable changes to the Elnora CLI will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [3.0.0](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.15...v3.0.0) (2026-12-28)


### ⚠ BREAKING CHANGES

* run the agent from scripts, and commands for the rest of the platform ([#339](https://github.com/Elnora-AI/elnora-cli/issues/339))

### Features

* **cli:** `api-keys create`, `api-keys revoke`, `api-keys set-policy`, `orgs invite`, `orgs cancel-invite`, `orgs resend-invite`, `orgs accept-invite`, `orgs update-role`, `orgs remove-member`, `account accept-terms` and `account delete` are gone. The web app does this now ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **cli:** `orgs create`, `orgs delete`, `orgs list-all`, `orgs set-stripe`, `account users` and the three legal document commands of `account` are gone, without a replacement in the CLI ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **cli:** new commands for routines, skills, knowledge sources, connections, models, the design profile, credits, usage, limits and bulk work, and more commands for files, folders, tasks and organization exports ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **cli:** new exit codes. 2 for an unknown command, an unknown option or a missing argument (was 1), 7 when the agent waits for a person, and 124 when the time limit for a reply is over (was 1) ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **cli:** on the new commands, an option that can be on or off has two forms, such as `--enabled` and `--no-enabled`. The options of released commands work as before ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **cli:** the `projects` and `flags` commands and `folders list` are gone, and so are the project options of the `tasks`, `files`, `folders`, `search` and `protocols` commands. Use `tasks list`, `folders roots` and `folders children`. `files upload-batch --folder` is now `--folder-id` ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **files:** `files content`, `files version-content` and `tasks attachment-content` print the file itself instead of a download link. `--output-file` saves it, and `--json` gives an object with `content`, `encoding` and `sha256` ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **files:** `files list` returns { items, page, pageSize, totalCount, truncated } with 50 files per page instead of a plain list, and `files upload` returns `fileId` and `versionId` ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **files:** `files restore` takes the version as `--version-id` and without it restores an archived file, `files working-copy` needs the task id as second argument, and `files confirm-upload` needs the version id ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* run the agent from scripts, and commands for the rest of the platform ([#339](https://github.com/Elnora-AI/elnora-cli/issues/339)) ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **run:** `elnora run` sends a prompt with files, waits for the reply and can save the files that the agent made ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **tasks:** `--wait` and `--stream` wait up to 30 minutes for the finished reply, and `--timeout` changes that. A reply that failed, was cancelled or was cut off now gives exit code 1 instead of 0 ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **tasks:** `tasks get` includes the messages only with `--include-messages`. With `--stream` into a pipe or a file, the reply is written once, at the end ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **whoami:** shows the user, the role and the scopes, and prints JSON when piped. `orgName` is now `organizationName` ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))


### Bug Fixes

* **cli:** a command that changes something and shows it afterwards needs read access too ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **cli:** a task title, a feedback title and a library folder name have at most 100 characters. `orgs update --description` is gone because it was never saved, and `--name` is required ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **cli:** in CSV output, a text that a spreadsheet would run as a formula gets a `'` in front ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **deps:** bump hono from 4.13.18 to 4.13.28 ([#336](https://github.com/Elnora-AI/elnora-cli/issues/336)) ([7805036](https://github.com/Elnora-AI/elnora-cli/commit/7805036c624f355cebc5d1ff6c440a2591bcf347))
* **doctor:** a failed check gives exit code 1, a redirect is a failed check, and `--profile` is respected. The projects skill is gone. An older CLI reports it as missing until you update the CLI ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **files:** `files upload-batch` no longer ends with exit code 0 when a file failed, and a file that the storage refused is no longer reported as uploaded. Empty files, files over 100 MB and blocked file types are refused first ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **files:** downloads keep names with letters outside English, such as `β-actin 10µM.csv` ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **files:** key and password files and the settings folder of Google Cloud are left out when a whole folder is uploaded ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **library:** `library create-folder --parent` creates the folder inside the parent instead of at the top ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **mcp:** `mcp serve --http` listens on 127.0.0.1 unless you set `--host`, offers only the tools that the API key may use, and sends a message without waiting for the reply unless `wait` or `stream` is set ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **mcp:** `mcp serve --stdio` uses the profile that you name with `--profile` ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **output:** CSV shows a nested value as JSON ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **output:** words and code in an answer that only look like a secret are no longer hidden, and more kinds of real keys are ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **protocols:** `protocols generate` sends the description to the agent. Before, it created the task and the message failed ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **setup:** `setup` without a saved key no longer replaces a working key in Cursor, VS Code or Codex with an empty one ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **tasks:** `tasks update --status` refuses a status that does not exist ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **tasks:** a mistyped id in `--file-refs` is refused. Before, the message was sent without the file ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **tasks:** when the answer to a send is lost, the error says to look at the task first, because the message may have arrived ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **update:** `update --install` stops when it cannot check the download against its checksum ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))
* **update:** `update --install` works on Linux, and on macOS the updated program starts again ([c1184f3](https://github.com/Elnora-AI/elnora-cli/commit/c1184f3cd2c72d8018ba12476989edcda374c213))

## [2.6.15](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.14...v2.6.15) (2026-12-11)


### Bug Fixes

* **deps:** bump commander to 15.1.0 and require Node.js 22.12+ ([#318](https://github.com/Elnora-AI/elnora-cli/issues/318)) ([ffa6b1b](https://github.com/Elnora-AI/elnora-cli/commit/ffa6b1b3a4c2bc5a2bd313c4ca1891d8d714c99e))

## [2.6.14](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.13...v2.6.14) (2026-12-07)


### Bug Fixes

* **deps:** bump cross-spawn from 7.0.6 to 7.1.2 ([#312](https://github.com/Elnora-AI/elnora-cli/issues/312)) ([ee5c55d](https://github.com/Elnora-AI/elnora-cli/commit/ee5c55d7fbafc66d663b7091e6a2ceb1b1560b4e))
* **deps:** bump tar from 7.5.22 to 8.0.5 ([#310](https://github.com/Elnora-AI/elnora-cli/issues/310)) ([a29636a](https://github.com/Elnora-AI/elnora-cli/commit/a29636a4807ab1c4083fcea3ad890517ef63c821))

## [2.6.13](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.12...v2.6.13) (2026-11-15)


### Bug Fixes

* **deps:** bump hono from 4.13.11 to 4.13.18 ([#298](https://github.com/Elnora-AI/elnora-cli/issues/298)) ([21f8479](https://github.com/Elnora-AI/elnora-cli/commit/21f8479bc8c5bf811e604e22811d6e3cd3e616d5))

## [2.6.12](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.11...v2.6.12) (2026-11-13)


### Bug Fixes

* **deps:** bump @hono/node-server from 2.1.3 to 2.1.8 ([#293](https://github.com/Elnora-AI/elnora-cli/issues/293)) ([2f1f26a](https://github.com/Elnora-AI/elnora-cli/commit/2f1f26ae77c620923adb772303bb18fc0f8a5db2))

## [2.6.11](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.10...v2.6.11) (2026-10-26)


### Bug Fixes

* **deps:** build the release binaries on Node 22.23.4 and raise dependency floors ([#282](https://github.com/Elnora-AI/elnora-cli/issues/282)) ([1c825c9](https://github.com/Elnora-AI/elnora-cli/commit/1c825c97e92b5eccff97852061d7fddd0d40e72b))

## [2.6.10](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.9...v2.6.10) (2026-10-24)


### Bug Fixes

* **deps:** bump body-parser, fast-uri, ip-address and undici via overrides ([#281](https://github.com/Elnora-AI/elnora-cli/issues/281)) ([57c0817](https://github.com/Elnora-AI/elnora-cli/commit/57c0817e6e0c27a60ebca4118d1469001640ca6b))
* **deps:** bump vite from 8.0.16 to 8.1.6 ([#279](https://github.com/Elnora-AI/elnora-cli/issues/279)) ([ea31588](https://github.com/Elnora-AI/elnora-cli/commit/ea31588141221539425f1d31bf34a3a5711297f1))

## [2.6.9](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.8...v2.6.9) (2026-10-19)


### Bug Fixes

* **deps:** bump 2 dependencies ([#271](https://github.com/Elnora-AI/elnora-cli/issues/271)) ([2b771ee](https://github.com/Elnora-AI/elnora-cli/commit/2b771ee0c7d321690e6ba691daa5077107c3aaf6))

## [2.6.8](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.7...v2.6.8) (2026-09-30)


### Bug Fixes

* **deps:** bump ip-address from 10.4.0 to 10.7.2 ([#260](https://github.com/Elnora-AI/elnora-cli/issues/260)) ([ad1d873](https://github.com/Elnora-AI/elnora-cli/commit/ad1d87378a5f137bba89e45460c12e748768f9fd))
* **deps:** bump undici from 8.10.0 to 8.11.2 ([#263](https://github.com/Elnora-AI/elnora-cli/issues/263)) ([c9d4dae](https://github.com/Elnora-AI/elnora-cli/commit/c9d4dae1725c34b83aa6e0b201ea1f110d768f37))

## [2.6.7](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.6...v2.6.7) (2026-09-10)


### Bug Fixes

* **deps:** bump 2 dependencies ([#237](https://github.com/Elnora-AI/elnora-cli/issues/237)) ([c3bdb17](https://github.com/Elnora-AI/elnora-cli/commit/c3bdb17398d92511640b7f6f1b5d3a7aa3549e47))

## [2.6.6](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.5...v2.6.6) (2026-09-03)


### Bug Fixes

* **deps:** bump 2 dependencies ([#234](https://github.com/Elnora-AI/elnora-cli/issues/234)) ([7d54aee](https://github.com/Elnora-AI/elnora-cli/commit/7d54aee214ee683f2eb23c463429c4a344b80456))

## [2.6.5](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.4...v2.6.5) (2026-08-27)


### Bug Fixes

* **auth:** stop calling retired /projects routes from auth and list commands ([#232](https://github.com/Elnora-AI/elnora-cli/issues/232)) ([b8403f2](https://github.com/Elnora-AI/elnora-cli/commit/b8403f208b4b1bc01324f6cef9fe473d637ec3e2))
* **cli:** send PUT, not PATCH, on the four update commands ([#233](https://github.com/Elnora-AI/elnora-cli/issues/233)) ([ec7ee08](https://github.com/Elnora-AI/elnora-cli/commit/ec7ee080f8d9a22ded750497df2ceaa2cdc1a150))
* **deps:** bump 2 dependencies ([#230](https://github.com/Elnora-AI/elnora-cli/issues/230)) ([f1dcf5c](https://github.com/Elnora-AI/elnora-cli/commit/f1dcf5c8658b241604df512fe3f7e50d564756ad))

## [2.6.4](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.3...v2.6.4) (2026-08-19)


### Bug Fixes

* **deps:** bump 2 dependencies ([#228](https://github.com/Elnora-AI/elnora-cli/issues/228)) ([c9eb65e](https://github.com/Elnora-AI/elnora-cli/commit/c9eb65e55656ad29770262da04c157260a5e35b7))

## [2.6.3](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.2...v2.6.3) (2026-08-02)


### Bug Fixes

* **deps:** bump postcss from 8.5.15 to 8.5.23 ([#226](https://github.com/Elnora-AI/elnora-cli/issues/226)) ([ca5d521](https://github.com/Elnora-AI/elnora-cli/commit/ca5d521498d1bcab154eb07372e0774492fc62e7))

## [2.6.2](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.1...v2.6.2) (2026-07-26)


### Bug Fixes

* **deps:** bump 3 dependencies ([#223](https://github.com/Elnora-AI/elnora-cli/issues/223)) ([eb6561d](https://github.com/Elnora-AI/elnora-cli/commit/eb6561d92c77a4f81f6982d63079d896fa8710ee))

## [2.6.1](https://github.com/Elnora-AI/elnora-cli/compare/v2.6.0...v2.6.1) (2026-07-22)


### Bug Fixes

* **deps:** bump body-parser from 2.2.2 to 2.3.0 ([#222](https://github.com/Elnora-AI/elnora-cli/issues/222)) ([31950b0](https://github.com/Elnora-AI/elnora-cli/commit/31950b0ac5d83e73520be2ba033f51e72b1a7425))
* **deps:** bump tar from 7.5.16 to 7.5.20 ([#219](https://github.com/Elnora-AI/elnora-cli/issues/219)) ([840c017](https://github.com/Elnora-AI/elnora-cli/commit/840c0174891510553de0def09fac087c90ff2b97))

## [2.6.0](https://github.com/Elnora-AI/elnora-cli/compare/v2.5.2...v2.6.0) (2026-07-18)


### Features

* deprecate the projects command group and move the auth check off the projects endpoint ([#213](https://github.com/Elnora-AI/elnora-cli/issues/213)) ([0afae89](https://github.com/Elnora-AI/elnora-cli/commit/0afae89cb6160dd1aa5f757ab4c3fa61033f3597))

## [2.5.2](https://github.com/Elnora-AI/elnora-cli/compare/v2.5.1...v2.5.2) (2026-07-16)


### Bug Fixes

* **release:** strip leading v from version so Homebrew formula is valid ([#211](https://github.com/Elnora-AI/elnora-cli/issues/211)) ([ac2c888](https://github.com/Elnora-AI/elnora-cli/commit/ac2c8885a3724109843115d45575d52226121aa9))

## [2.5.1](https://github.com/Elnora-AI/elnora-cli/compare/v2.5.0...v2.5.1) (2026-07-14)


### Bug Fixes

* sync all skills to plugins + refresh skill docs for the new commands ([#207](https://github.com/Elnora-AI/elnora-cli/issues/207)) ([82b5e6a](https://github.com/Elnora-AI/elnora-cli/commit/82b5e6aef0b78f00fac39d440c2ed6226dec7d9a))

## [2.5.0](https://github.com/Elnora-AI/elnora-cli/compare/v2.4.0...v2.5.0) (2026-07-14)


### Features

* KB folder-mutation repoint + review queue, auto-tidy & task-lifecycle commands ([#205](https://github.com/Elnora-AI/elnora-cli/issues/205)) ([443125d](https://github.com/Elnora-AI/elnora-cli/commit/443125d6abc49f06c05eadfa99857f362bab6b2f))

## [2.4.0](https://github.com/Elnora-AI/elnora-cli/compare/v2.3.0...v2.4.0) (2026-07-14)


### Features

* **sharing:** file & folder sharing, file move, and member directory ([#201](https://github.com/Elnora-AI/elnora-cli/issues/201)) ([61bf2e4](https://github.com/Elnora-AI/elnora-cli/commit/61bf2e429e05f566d864e4f219a1c80f4d1c01b8))

## [2.3.0](https://github.com/Elnora-AI/elnora-cli/compare/v2.2.1...v2.3.0) (2026-07-13)


### Features

* **folders:** add Knowledge Base folder read commands ([#195](https://github.com/Elnora-AI/elnora-cli/issues/195)) ([af9f5f8](https://github.com/Elnora-AI/elnora-cli/commit/af9f5f8eaa22dabc924519e598770865f3a8d5e4))

## [2.2.1](https://github.com/Elnora-AI/elnora-cli/compare/v2.2.0...v2.2.1) (2026-07-09)


### Bug Fixes

* use PUT for account update; restore tool-description parity ([#193](https://github.com/Elnora-AI/elnora-cli/issues/193)) ([1913d05](https://github.com/Elnora-AI/elnora-cli/commit/1913d05bea88da6a1a98aae4ae057ee3fd8280c9))

## [2.2.0](https://github.com/Elnora-AI/elnora-cli/compare/v2.1.2...v2.2.0) (2026-07-09)


### Features

* CLI reference generator for docs.elnora.ai ([#183](https://github.com/Elnora-AI/elnora-cli/issues/183)) ([e2dacbd](https://github.com/Elnora-AI/elnora-cli/commit/e2dacbdf26ed81ce62cbbd405c48b6ea89f126cc))
* make project optional on create/list/upload/fork commands ([#191](https://github.com/Elnora-AI/elnora-cli/issues/191)) ([ca985b0](https://github.com/Elnora-AI/elnora-cli/commit/ca985b0bc89c92a19837f47a4451cf6a37952e70))

## [2.1.2](https://github.com/Elnora-AI/elnora-cli/compare/v2.1.1...v2.1.2) (2026-06-17)


### Bug Fixes

* **deps:** bump hono from 4.12.23 to 4.12.25 ([#174](https://github.com/Elnora-AI/elnora-cli/issues/174)) ([407e85b](https://github.com/Elnora-AI/elnora-cli/commit/407e85b2458273ce08994b6611fc67e940f24b59))

## [2.1.1](https://github.com/Elnora-AI/elnora-cli/compare/v2.1.0...v2.1.1) (2026-06-17)


### Bug Fixes

* **deps:** bump 3 dependencies ([#172](https://github.com/Elnora-AI/elnora-cli/issues/172)) ([6c7d52f](https://github.com/Elnora-AI/elnora-cli/commit/6c7d52f8e0d7a7a07ba621b5d003d5573ac42de5))

## [2.1.0](https://github.com/Elnora-AI/elnora-cli/compare/v2.0.5...v2.1.0) (2026-06-09)


### Features

* **cli:** TTY-aware output, config show, secure/stdin input, doctor & banner DX ([#164](https://github.com/Elnora-AI/elnora-cli/issues/164)) ([66acc0f](https://github.com/Elnora-AI/elnora-cli/commit/66acc0fa7e5044883eb4c0d1730a54960dc30b5c))

## [2.0.5](https://github.com/Elnora-AI/elnora-cli/compare/v2.0.4...v2.0.5) (2026-06-05)


### Bug Fixes

* **cli:** doctor accuracy, install-aware updater, actionable network errors ([#161](https://github.com/Elnora-AI/elnora-cli/issues/161)) ([cd2ee3a](https://github.com/Elnora-AI/elnora-cli/commit/cd2ee3a36b052c49d8302375e633ca455ac2fada))

## [2.0.4](https://github.com/Elnora-AI/elnora-cli/compare/v2.0.3...v2.0.4) (2026-06-05)


### Bug Fixes

* **deps:** bump hono from 4.12.18 to 4.12.23 ([#158](https://github.com/Elnora-AI/elnora-cli/issues/158)) ([0a5ff07](https://github.com/Elnora-AI/elnora-cli/commit/0a5ff07a06b56905cdab345f27e5f187c505c441))

## [2.0.3](https://github.com/Elnora-AI/elnora-cli/compare/v2.0.2...v2.0.3) (2026-05-25)


### Bug Fixes

* **deps:** bump qs from 6.15.0 to 6.15.2 ([#149](https://github.com/Elnora-AI/elnora-cli/issues/149)) ([dcb75dc](https://github.com/Elnora-AI/elnora-cli/commit/dcb75dcdfe2276b894ffde4c7c996149aacdd5ec))

## [2.0.2](https://github.com/Elnora-AI/elnora-cli/compare/v2.0.1...v2.0.2) (2026-05-19)


### Bug Fixes

* **orgs:** use stripeCustomerId in set-stripe wire payload ([#146](https://github.com/Elnora-AI/elnora-cli/issues/146)) ([2fe3874](https://github.com/Elnora-AI/elnora-cli/commit/2fe3874d11bf7bb488f950db8a866e15d48af884))

## [2.0.1](https://github.com/Elnora-AI/elnora-cli/compare/v2.0.0...v2.0.1) (2026-05-15)


### Bug Fixes

* **deps:** bump 2 dependencies ([#137](https://github.com/Elnora-AI/elnora-cli/issues/137)) ([f232761](https://github.com/Elnora-AI/elnora-cli/commit/f2327618682f812f64c78b7819f7353e02af5b9f))

## [2.0.0](https://github.com/Elnora-AI/elnora-cli/compare/v1.5.6...v2.0.0) (2026-05-07)


### ⚠ BREAKING CHANGES

* drop Node 20 support, require Node 22+ ([#135](https://github.com/Elnora-AI/elnora-cli/issues/135))

### Features

* drop Node 20 support, require Node 22+ ([#135](https://github.com/Elnora-AI/elnora-cli/issues/135)) ([7a482a1](https://github.com/Elnora-AI/elnora-cli/commit/7a482a1437417871dda2defd52eed35f92ad60f3))

## [1.5.6](https://github.com/Elnora-AI/elnora-cli/compare/v1.5.5...v1.5.6) (2026-05-06)


### Bug Fixes

* **deps:** bump ip-address from 10.1.0 to 10.2.0 ([#119](https://github.com/Elnora-AI/elnora-cli/issues/119)) ([815f0e8](https://github.com/Elnora-AI/elnora-cli/commit/815f0e86a8f81760468090be1b08f5dfb2ee42f3))

## [1.5.5](https://github.com/Elnora-AI/elnora-cli/compare/v1.5.4...v1.5.5) (2026-05-06)


### Bug Fixes

* **ci:** clean up workflow config ([#120](https://github.com/Elnora-AI/elnora-cli/issues/120)) ([d0a661b](https://github.com/Elnora-AI/elnora-cli/commit/d0a661b9f22594ba1205267947eda653b2bfffcb))

## [1.5.4](https://github.com/Elnora-AI/elnora-cli/compare/v1.5.3...v1.5.4) (2026-04-30)


### Bug Fixes

* **scrub:** allow long pure-letter strings to pass through ([#116](https://github.com/Elnora-AI/elnora-cli/issues/116)) ([0652711](https://github.com/Elnora-AI/elnora-cli/commit/0652711e86e7c6ff9a22f9b79d7d063bb018eafa))

## [1.5.3](https://github.com/Elnora-AI/elnora-cli/compare/v1.5.2...v1.5.3) (2026-04-29)


### Bug Fixes

* **release:** unblock v1.5.x publishing + Windows spawn resolution ([#113](https://github.com/Elnora-AI/elnora-cli/issues/113)) ([32e263d](https://github.com/Elnora-AI/elnora-cli/commit/32e263d02d7bb7ca52517987c2e51383de5968a1))

## [1.5.2](https://github.com/Elnora-AI/elnora-cli/compare/v1.5.1...v1.5.2) (2026-04-29)


### Bug Fixes

* **setup:** register marketplace via `claude plugin marketplace add` ([#111](https://github.com/Elnora-AI/elnora-cli/issues/111)) ([c592807](https://github.com/Elnora-AI/elnora-cli/commit/c592807f6c3d23b7c68b7fbd9126fd94bf522f70))

## [1.5.1](https://github.com/Elnora-AI/elnora-cli/compare/v1.5.0...v1.5.1) (2026-04-28)


### Bug Fixes

* **installer:** Windows ARM64 build + iex-safe error handling ([#109](https://github.com/Elnora-AI/elnora-cli/issues/109)) ([a07ca67](https://github.com/Elnora-AI/elnora-cli/commit/a07ca675ca0cc4f71508b3bb43e7d5277f7b6ff4))

## [1.5.0](https://github.com/Elnora-AI/elnora-cli/compare/v1.4.0...v1.5.0) (2026-04-21)


### Features

* **commands:** add `protocols.generate` — create a task and send its description in one call ([#105](https://github.com/Elnora-AI/elnora-cli/issues/105))
* **ci:** enforce command parity between the CLI and the hosted MCP server ([#105](https://github.com/Elnora-AI/elnora-cli/issues/105))
* **ci:** lint PR titles to conventional-commits format ([#106](https://github.com/Elnora-AI/elnora-cli/issues/106)) ([8b867c9](https://github.com/Elnora-AI/elnora-cli/commit/8b867c90c5eb1852a4df3cbf3d377f475163eafb))

## [1.4.0](https://github.com/Elnora-AI/elnora-cli/compare/v1.3.5...v1.4.0) (2026-04-20)


### Features

* dual-mode skills, trigger cleanup, enhanced doctor, CI smoke tests ([#102](https://github.com/Elnora-AI/elnora-cli/issues/102)) ([201ffc4](https://github.com/Elnora-AI/elnora-cli/commit/201ffc44af6cc399405b96b9df386a672b4b199c))


### Bug Fixes

* **doctor:** unbreak plugin-version test across release bumps ([#104](https://github.com/Elnora-AI/elnora-cli/issues/104)) ([586abcb](https://github.com/Elnora-AI/elnora-cli/commit/586abcb93a8738183e67ea8710b36594b42bf47f))

## [1.3.5](https://github.com/Elnora-AI/elnora-cli/compare/v1.3.4...v1.3.5) (2026-04-17)


### Bug Fixes

* resolve critical usability issues blocking first-time install (ELN-627, ELN-628, ELN-629, ELN-630, ELN-631) ([#99](https://github.com/Elnora-AI/elnora-cli/issues/99)) ([26d55c8](https://github.com/Elnora-AI/elnora-cli/commit/26d55c87b2c5481481d096e65984c9049ab526d6))

## [1.3.4](https://github.com/Elnora-AI/elnora-cli/compare/v1.3.3...v1.3.4) (2026-04-13)


### Bug Fixes

* simplify update skill to follow printed instructions ([#93](https://github.com/Elnora-AI/elnora-cli/issues/93)) ([611ed69](https://github.com/Elnora-AI/elnora-cli/commit/611ed69d32759863490668850f876eea72fc56e4))

## [1.3.3](https://github.com/Elnora-AI/elnora-cli/compare/v1.3.2...v1.3.3) (2026-04-13)


### Bug Fixes

* use npm install [@latest](https://github.com/latest) instead of npm update for upgrades ([#91](https://github.com/Elnora-AI/elnora-cli/issues/91)) ([091a144](https://github.com/Elnora-AI/elnora-cli/commit/091a144aec06c7540f555a27f42c5b85291fdabf))

## [1.3.2](https://github.com/Elnora-AI/elnora-cli/compare/v1.3.1...v1.3.2) (2026-04-13)


### Bug Fixes

* use build-npm.mjs to inject version into npm package ([#89](https://github.com/Elnora-AI/elnora-cli/issues/89)) ([7e050ce](https://github.com/Elnora-AI/elnora-cli/commit/7e050ce8d6653dbdfe956e24c51c3d22702a2eb4))

## [1.3.1](https://github.com/Elnora-AI/elnora-cli/compare/v1.3.0...v1.3.1) (2026-04-13)


### Bug Fixes

* clarify project ID workflow in skills to reduce Claude Code confusion ([#86](https://github.com/Elnora-AI/elnora-cli/issues/86)) ([919b099](https://github.com/Elnora-AI/elnora-cli/commit/919b0996aaaf4b1bf2096683919bacbb4adda661))
* make update check-only by default, add --install flag ([#88](https://github.com/Elnora-AI/elnora-cli/issues/88)) ([bb33825](https://github.com/Elnora-AI/elnora-cli/commit/bb338257648c8d5f975982c021805404cdaefc3d))

## [1.3.0](https://github.com/Elnora-AI/elnora-cli/compare/v1.2.1...v1.3.0) (2026-04-13)


### Features

* add multi-platform setup and fix plugin distribution ([#84](https://github.com/Elnora-AI/elnora-cli/issues/84)) ([b1fb025](https://github.com/Elnora-AI/elnora-cli/commit/b1fb0259b618b232962fbd15e3b32f8fbc61772d))

## [1.2.1](https://github.com/Elnora-AI/elnora-cli/compare/v1.2.0...v1.2.1) (2026-04-13)


### Bug Fixes

* use RELEASE_BOT_PAT for cross-repo release steps ([#82](https://github.com/Elnora-AI/elnora-cli/issues/82)) ([5421aa1](https://github.com/Elnora-AI/elnora-cli/commit/5421aa1979417167b2e25eff4d75f023c9b750f2))

## [1.2.0](https://github.com/Elnora-AI/elnora-cli/compare/v1.1.3...v1.2.0) (2026-04-13)


### Features

* **orgs:** add resend-invite command and smart invite upsert (ELN-619) ([#76](https://github.com/Elnora-AI/elnora-cli/issues/76)) ([e8b0736](https://github.com/Elnora-AI/elnora-cli/commit/e8b0736cba48e6f920488432818a2acdcdfdb0ee))


### Bug Fixes

* align CLI streaming skills and add MCP error visibility ([#80](https://github.com/Elnora-AI/elnora-cli/issues/80)) ([910d944](https://github.com/Elnora-AI/elnora-cli/commit/910d944dffa49fa3404f589e0fa1b7bef9748fbc))

## [1.1.3](https://github.com/Elnora-AI/elnora-cli/compare/cli-v1.1.2...cli-v1.1.3) (2026-04-09)


### Bug Fixes

* CLI post-release fixes — publishing, cleanup, onboarding, and streaming ([#56](https://github.com/Elnora-AI/elnora-cli/issues/56)) ([ff8807b](https://github.com/Elnora-AI/elnora-cli/commit/ff8807bb800a18885d100b76d12b024531dfa501))
* use DEPENDABOT_PAT for cross-repo pushes in release workflow ([#67](https://github.com/Elnora-AI/elnora-cli/issues/67)) ([3d9032c](https://github.com/Elnora-AI/elnora-cli/commit/3d9032c49850c2799c3d0ee66ec81a14f5f587f7))

## [1.1.2](https://github.com/Elnora-AI/elnora-cli/compare/cli-v1.1.1...cli-v1.1.2) (2026-04-04)


### Bug Fixes

* **skills:** rewrite all skills to match TypeScript CLI architecture ([#50](https://github.com/Elnora-AI/elnora-cli/issues/50)) ([e1843ff](https://github.com/Elnora-AI/elnora-cli/commit/e1843ffe3083dcc42c4d3c8428692eee52d1ceb3))

## [1.1.1](https://github.com/Elnora-AI/elnora-cli/compare/cli-v1.1.0...cli-v1.1.1) (2026-04-04)


### Bug Fixes

* add npm provenance for 2FA-free publishing ([#47](https://github.com/Elnora-AI/elnora-cli/issues/47)) ([fe7e3fa](https://github.com/Elnora-AI/elnora-cli/commit/fe7e3fa4ddd72b66598c25a0636315562c992cc7))

## [1.1.0](https://github.com/Elnora-AI/elnora-cli/compare/cli-v1.0.0...cli-v1.1.0) (2026-04-04)


### Features

* add 55 new CLI commands covering all v1 API endpoints ([#8](https://github.com/Elnora-AI/elnora-cli/issues/8)) ([26db63a](https://github.com/Elnora-AI/elnora-cli/commit/26db63ac6fabfcfa293d36dc7eaf747346f3c9bf))
* add automatic update check on CLI startup ([#23](https://github.com/Elnora-AI/elnora-cli/issues/23)) ([6754d92](https://github.com/Elnora-AI/elnora-cli/commit/6754d92f8f6147b2c1db24df6270b3f54dccff43))
* add Claude Code plugin config and skills ([95b6e93](https://github.com/Elnora-AI/elnora-cli/commit/95b6e93952c5c080957aa234585fc1fa0618cc61))
* add CLI source code, README, and project config ([a87303d](https://github.com/Elnora-AI/elnora-cli/commit/a87303d5e7c3c99b24f1eafdcbd574b46d4aabe7))
* add global --org flag for multi-org support ([#25](https://github.com/Elnora-AI/elnora-cli/issues/25)) ([b5cc651](https://github.com/Elnora-AI/elnora-cli/commit/b5cc651330d093a5db0a013952917fc593ce3e08))
* add health command and fix file upload ([#17](https://github.com/Elnora-AI/elnora-cli/issues/17)) ([da029d6](https://github.com/Elnora-AI/elnora-cli/commit/da029d616528b976a45d6124da8c9d07c310473b))
* add profile support for multi-org API key management ([#29](https://github.com/Elnora-AI/elnora-cli/issues/29)) ([e82059c](https://github.com/Elnora-AI/elnora-cli/commit/e82059c0cf185082a13b4e2a7355db66b69f5acb))
* add repo scaffolding — README, CI, issue templates, security policy ([bf6152e](https://github.com/Elnora-AI/elnora-cli/commit/bf6152e32f691f0673352c71d0cf5a1c850d1cfe))
* automatic update check on CLI startup ([#21](https://github.com/Elnora-AI/elnora-cli/issues/21)) ([342e302](https://github.com/Elnora-AI/elnora-cli/commit/342e3027c8433ca3c1ae3f07024ff0a397992727))
* complete CLI skills coverage and add permission defaults ([#18](https://github.com/Elnora-AI/elnora-cli/issues/18)) ([3eda49a](https://github.com/Elnora-AI/elnora-cli/commit/3eda49acc9d60793cccca12eb636d91c67490eec))
* rewrite Elnora CLI from Python to TypeScript ([#41](https://github.com/Elnora-AI/elnora-cli/issues/41)) ([84f9233](https://github.com/Elnora-AI/elnora-cli/commit/84f9233396f6f4aea27580f6867e64afbf23b8d6))


### Bug Fixes

* **ci:** close/reopen release PR to trigger CI checks ([#12](https://github.com/Elnora-AI/elnora-cli/issues/12)) ([7037b4c](https://github.com/Elnora-AI/elnora-cli/commit/7037b4ca33e7f0a8af52215df53f4d1cb57b9a5a))
* **ci:** switch to release-please, remove broken semantic-release ([#10](https://github.com/Elnora-AI/elnora-cli/issues/10)) ([28386cb](https://github.com/Elnora-AI/elnora-cli/commit/28386cb567760c2c9f4c253419be118685fec921))
* **ci:** use PAT for release-please to trigger CI on release PRs ([#15](https://github.com/Elnora-AI/elnora-cli/issues/15)) ([256bd56](https://github.com/Elnora-AI/elnora-cli/commit/256bd56d03890861c0617e84a54e49869849f339))
* **cli:** harden security, add rate-limit retry, and update docs ([#33](https://github.com/Elnora-AI/elnora-cli/issues/33)) ([c201367](https://github.com/Elnora-AI/elnora-cli/commit/c2013677ebc7267f098d3f815392c4b0d70bd9e3))
* **cli:** use correct endpoint key for org delete ([#35](https://github.com/Elnora-AI/elnora-cli/issues/35)) ([be041cb](https://github.com/Elnora-AI/elnora-cli/commit/be041cbd2858ffc17959c718d3c1ea89751e6b79))
* **docs:** clean up README — remove API key format, fix plugin section ([#5](https://github.com/Elnora-AI/elnora-cli/issues/5)) ([561ad61](https://github.com/Elnora-AI/elnora-cli/commit/561ad6130787fe1c9533a7bef54e7a280a85acec))
* remove flags command (feature flags are SystemAdmin-only) ([#27](https://github.com/Elnora-AI/elnora-cli/issues/27)) ([394e747](https://github.com/Elnora-AI/elnora-cli/commit/394e7470a826e7658a0ceeb5c581ca560cf713b6))
* **skills:** correct inaccuracies and add missing commands ([#31](https://github.com/Elnora-AI/elnora-cli/issues/31)) ([a01a4af](https://github.com/Elnora-AI/elnora-cli/commit/a01a4afbdac5e09fd30d4c448923899252c8465b))
* update docs for client-readiness fixes ([06305ba](https://github.com/Elnora-AI/elnora-cli/commit/06305ba2431c37d8e401f02c8ab3f535fec1e92d))
* use macos-latest for Intel Mac builds (macos-13 deprecated) ([#46](https://github.com/Elnora-AI/elnora-cli/issues/46)) ([ce79285](https://github.com/Elnora-AI/elnora-cli/commit/ce79285e624cf9e869df1206a685cf935ef9f8b4))

## [0.7.3](https://github.com/Elnora-AI/elnora-cli/compare/elnora-v0.7.2...elnora-v0.7.3) (2026-03-16)


### Bug Fixes

* **cli:** use correct endpoint key for org delete ([#35](https://github.com/Elnora-AI/elnora-cli/issues/35)) ([be041cb](https://github.com/Elnora-AI/elnora-cli/commit/be041cbd2858ffc17959c718d3c1ea89751e6b79))

## [0.7.2](https://github.com/Elnora-AI/elnora-cli/compare/elnora-v0.7.1...elnora-v0.7.2) (2026-03-13)


### Bug Fixes

* **cli:** harden security, add rate-limit retry, and update docs ([#33](https://github.com/Elnora-AI/elnora-cli/issues/33)) ([c201367](https://github.com/Elnora-AI/elnora-cli/commit/c2013677ebc7267f098d3f815392c4b0d70bd9e3))

## [0.7.1](https://github.com/Elnora-AI/elnora-cli/compare/elnora-v0.7.0...elnora-v0.7.1) (2026-03-13)


### Bug Fixes

* **skills:** correct inaccuracies and add missing commands ([#31](https://github.com/Elnora-AI/elnora-cli/issues/31)) ([a01a4af](https://github.com/Elnora-AI/elnora-cli/commit/a01a4afbdac5e09fd30d4c448923899252c8465b))

## [0.7.0](https://github.com/Elnora-AI/elnora-cli/compare/elnora-v0.6.1...elnora-v0.7.0) (2026-03-08)


### Features

* add profile support for multi-org API key management ([#29](https://github.com/Elnora-AI/elnora-cli/issues/29)) ([e82059c](https://github.com/Elnora-AI/elnora-cli/commit/e82059c0cf185082a13b4e2a7355db66b69f5acb))

## [0.6.1](https://github.com/Elnora-AI/elnora-cli/compare/elnora-v0.6.0...elnora-v0.6.1) (2026-03-07)


### Bug Fixes

* remove flags command (feature flags are SystemAdmin-only) ([#27](https://github.com/Elnora-AI/elnora-cli/issues/27)) ([394e747](https://github.com/Elnora-AI/elnora-cli/commit/394e7470a826e7658a0ceeb5c581ca560cf713b6))

## [0.6.0](https://github.com/Elnora-AI/elnora-cli/compare/elnora-v0.5.0...elnora-v0.6.0) (2026-03-07)


### Features

* add global --org flag for multi-org support ([#25](https://github.com/Elnora-AI/elnora-cli/issues/25)) ([b5cc651](https://github.com/Elnora-AI/elnora-cli/commit/b5cc651330d093a5db0a013952917fc593ce3e08))

## [0.5.0](https://github.com/Elnora-AI/elnora-cli/compare/elnora-v0.4.0...elnora-v0.5.0) (2026-03-06)


### Features

* add automatic update check on CLI startup ([#23](https://github.com/Elnora-AI/elnora-cli/issues/23)) ([6754d92](https://github.com/Elnora-AI/elnora-cli/commit/6754d92f8f6147b2c1db24df6270b3f54dccff43))

## [0.4.0](https://github.com/Elnora-AI/elnora-cli/compare/elnora-v0.3.0...elnora-v0.4.0) (2026-03-05)


### Features

* automatic update check on CLI startup ([#21](https://github.com/Elnora-AI/elnora-cli/issues/21)) ([342e302](https://github.com/Elnora-AI/elnora-cli/commit/342e3027c8433ca3c1ae3f07024ff0a397992727))

## [0.3.0](https://github.com/Elnora-AI/elnora-cli/compare/elnora-v0.2.0...elnora-v0.3.0) (2026-03-05)


### Features

* add health command and fix file upload ([#17](https://github.com/Elnora-AI/elnora-cli/issues/17)) ([da029d6](https://github.com/Elnora-AI/elnora-cli/commit/da029d616528b976a45d6124da8c9d07c310473b))
* complete CLI skills coverage and add permission defaults ([#18](https://github.com/Elnora-AI/elnora-cli/issues/18)) ([3eda49a](https://github.com/Elnora-AI/elnora-cli/commit/3eda49acc9d60793cccca12eb636d91c67490eec))

## [0.2.0](https://github.com/Elnora-AI/elnora-cli/compare/elnora-v0.1.0...elnora-v0.2.0) (2026-03-05)


### Features

* add 55 new CLI commands covering all v1 API endpoints ([#8](https://github.com/Elnora-AI/elnora-cli/issues/8)) ([26db63a](https://github.com/Elnora-AI/elnora-cli/commit/26db63ac6fabfcfa293d36dc7eaf747346f3c9bf))
* add Claude Code plugin config and skills ([95b6e93](https://github.com/Elnora-AI/elnora-cli/commit/95b6e93952c5c080957aa234585fc1fa0618cc61))
* add CLI source code, README, and project config ([a87303d](https://github.com/Elnora-AI/elnora-cli/commit/a87303d5e7c3c99b24f1eafdcbd574b46d4aabe7))
* add repo scaffolding — README, CI, issue templates, security policy ([bf6152e](https://github.com/Elnora-AI/elnora-cli/commit/bf6152e32f691f0673352c71d0cf5a1c850d1cfe))


### Bug Fixes

* **ci:** close/reopen release PR to trigger CI checks ([#12](https://github.com/Elnora-AI/elnora-cli/issues/12)) ([7037b4c](https://github.com/Elnora-AI/elnora-cli/commit/7037b4ca33e7f0a8af52215df53f4d1cb57b9a5a))
* **ci:** switch to release-please, remove broken semantic-release ([#10](https://github.com/Elnora-AI/elnora-cli/issues/10)) ([28386cb](https://github.com/Elnora-AI/elnora-cli/commit/28386cb567760c2c9f4c253419be118685fec921))
* **ci:** use PAT for release-please to trigger CI on release PRs ([#15](https://github.com/Elnora-AI/elnora-cli/issues/15)) ([256bd56](https://github.com/Elnora-AI/elnora-cli/commit/256bd56d03890861c0617e84a54e49869849f339))
* **docs:** clean up README — remove API key format, fix plugin section ([#5](https://github.com/Elnora-AI/elnora-cli/issues/5)) ([561ad61](https://github.com/Elnora-AI/elnora-cli/commit/561ad6130787fe1c9533a7bef54e7a280a85acec))
* update docs for client-readiness fixes ([06305ba](https://github.com/Elnora-AI/elnora-cli/commit/06305ba2431c37d8e401f02c8ab3f535fec1e92d))


### Documentation

* add Claude Code plugin section to README ([#4](https://github.com/Elnora-AI/elnora-cli/issues/4)) ([ed68aba](https://github.com/Elnora-AI/elnora-cli/commit/ed68abaf9b6e11bd19d0a4582376c8b65ea63658))

## [Unreleased]

### Added

- `elnora health` command — check platform availability (no auth required)

## [0.1.0] - 2026-03-04

### Added

- Initial release of Elnora CLI
- 6 command groups: `auth`, `projects`, `tasks`, `files`, `search`, `completion`
- Projects: list, get, create
- Tasks: list, get, create, send message, get messages, update, archive
- Files: list, get, content, versions
- Search: tasks, files
- Global options: `--compact`, `--output json|csv`, `--fields`
- Shell completions for bash, zsh, and fish
- Structured JSON/CSV output with machine-readable error codes
- Interactive `auth login` command with guided setup and `auth logout`
- API key resolution: env var, `.env` file, or `~/.elnora/config.toml`
- Credential scrubbing in all error output
- SSRF protection and redirect blocking
- Request throttling (100ms minimum between requests)

[Unreleased]: https://github.com/Elnora-AI/elnora-cli/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Elnora-AI/elnora-cli/releases/tag/v0.1.0
