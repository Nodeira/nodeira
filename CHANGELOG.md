# [1.25.0](https://github.com/Nodeira/nodeira/compare/v1.24.1...v1.25.0) (2027-01-02)


### Features

* **android:** update the workspace, editor, canvas and account settings ([#74](https://github.com/Nodeira/nodeira/issues/74)) ([f4d60e4](https://github.com/Nodeira/nodeira/commit/f4d60e48f9dd31de34e7ba5cdad7890fd6e4078c))

# [1.24.0](https://github.com/Nodeira/nodeira/compare/v1.23.1...v1.24.0) (2026-09-04)


### Features

* **desktop:** use Nodeira app icon ([f9a0ebe](https://github.com/Nodeira/nodeira/commit/f9a0ebeee579dabfacb70c74ff065d8fd1c65bc2))

## [1.23.1](https://github.com/Nodeira/nodeira/compare/v1.23.0...v1.23.1) (2026-08-29)


### Bug Fixes

* **desktop:** include Squirrel RELEASES/nupkg in Windows release artifacts ([e59ebdf](https://github.com/Nodeira/nodeira/commit/e59ebdfcdf5e5800d1caddcffd03034ce3680533))

# [1.23.0](https://github.com/Nodeira/nodeira/compare/v1.22.2...v1.23.0) (2026-08-25)


### Features

* **web:** let editor links show custom display text ([d70ab02](https://github.com/Nodeira/nodeira/commit/d70ab021f2317f123bf19907aa775efe45db0334))

## [1.22.2](https://github.com/Nodeira/nodeira/compare/v1.22.1...v1.22.2) (2026-08-22)


### Bug Fixes

* **api:** type UpdateFolderDto.parentId as nullable ([d89c727](https://github.com/Nodeira/nodeira/commit/d89c7273b05b5d705b308fad8f7aad7c4cffdc18))
* **mobile:** anchor row menus correctly, add folder rename/delete/move ([5605d9f](https://github.com/Nodeira/nodeira/commit/5605d9fb9125bc517af1216c8dfda686c7fee24b))

## [1.22.1](https://github.com/Nodeira/nodeira/compare/v1.22.0...v1.22.1) (2026-08-21)


### Bug Fixes

* **api:** allow cross-origin loading of attachments for desktop/Android ([f39f0f7](https://github.com/Nodeira/nodeira/commit/f39f0f7ec1eabd18dc69e212b720395723618036))
* **desktop:** allow the desktop CSP to load attachment images too ([b56c813](https://github.com/Nodeira/nodeira/commit/b56c813fad6e1907197c6570c78c3ef0b44e9462))
* **desktop:** use electron-squirrel-startup for installer lifecycle ([545b014](https://github.com/Nodeira/nodeira/commit/545b014ad98056373ccb3885be7ae5bdb0809fd2))
* **web:** stop prefixing canvas drag ids, disambiguate by note lookup ([e86edd3](https://github.com/Nodeira/nodeira/commit/e86edd392ececc8c5ee040d415f6ba3b7206f413))

# [1.22.0](https://github.com/Nodeira/nodeira/compare/v1.21.1...v1.22.0) (2026-08-21)


### Features

* **api:** soft-delete notes/folders/canvases into a 30-day trash ([b4901c0](https://github.com/Nodeira/nodeira/commit/b4901c0bbb69164dce3d6ec8138e2c6a271513e5))
* **desktop:** in-app auto-update ([cd1e1d9](https://github.com/Nodeira/nodeira/commit/cd1e1d9773f518c918729ebcb86a08b6c3c8355a))

## [1.21.1](https://github.com/Nodeira/nodeira/compare/v1.21.0...v1.21.1) (2026-08-19)


### Bug Fixes

* **web:** drag canvases into folders, like notes ([12d0c4e](https://github.com/Nodeira/nodeira/commit/12d0c4e21b087e5161afa0a4af40b49c8b5c175c))

# [1.21.0](https://github.com/Nodeira/nodeira/compare/v1.20.0...v1.21.0) (2026-08-17)


### Features

* **mobile:** canvases live in folders alongside notes, with New canvas ([aa6c704](https://github.com/Nodeira/nodeira/commit/aa6c70408c024e3cb8c7643cf160e4600ffd9d17))

# [1.20.0](https://github.com/Nodeira/nodeira/compare/v1.19.0...v1.20.0) (2026-08-17)


### Features

* **web:** drag and drop images onto the canvas ([c7c1190](https://github.com/Nodeira/nodeira/commit/c7c11904d21a5cbfed1de0c80edf9eede9158201))

# [1.19.0](https://github.com/Nodeira/nodeira/compare/v1.18.0...v1.19.0) (2026-08-17)


### Features

* **web:** canvases live in folders alongside notes, with a type filter ([d4f73d4](https://github.com/Nodeira/nodeira/commit/d4f73d4aabc7d934796dd0e8bd146371bf5ffe8c)), closes [#56](https://github.com/Nodeira/nodeira/issues/56)

# [1.18.0](https://github.com/Nodeira/nodeira/compare/v1.17.0...v1.18.0) (2026-08-15)


### Bug Fixes

* **web:** resolve deep links against the origin root, not the visited path ([6fbe847](https://github.com/Nodeira/nodeira/commit/6fbe847c8b7670546d722c347312a565adcb8972))
* **web:** three canvas bugs found in the never-performed manual QA pass ([645e1de](https://github.com/Nodeira/nodeira/commit/645e1dea0e504cb80190c1543ab43271e84ecf3f)), closes [#15](https://github.com/Nodeira/nodeira/issues/15)


### Features

* **mobile:** offline write queue for create/rename/pin/move/delete ([eb74a1a](https://github.com/Nodeira/nodeira/commit/eb74a1a52d9873ecd702090b5726934233e78c1f)), closes [#48](https://github.com/Nodeira/nodeira/issues/48)

# [1.17.0](https://github.com/Nodeira/nodeira/compare/v1.16.2...v1.17.0) (2026-08-15)


### Features

* **api:** make note creation idempotent on a client-chosen id ([d9dfd4a](https://github.com/Nodeira/nodeira/commit/d9dfd4a2d6152af2aff0f0d90b705b0a3d19d691))

## [1.16.2](https://github.com/Nodeira/nodeira/compare/v1.16.1...v1.16.2) (2026-08-15)


### Bug Fixes

* **reminders:** honour the reminder time zone when advancing recurrence ([72ee71e](https://github.com/Nodeira/nodeira/commit/72ee71e699efe546a7a091f429eb14329d1b6247))

## [1.16.1](https://github.com/Nodeira/nodeira/compare/v1.16.0...v1.16.1) (2026-08-11)


### Performance Improvements

* **web:** load React Flow and react-pdf on demand ([6649f9f](https://github.com/Nodeira/nodeira/commit/6649f9ffd983fe1df7f37551d994fe063b822aea))

# [1.16.0](https://github.com/Nodeira/nodeira/compare/v1.15.0...v1.16.0) (2026-08-09)


### Bug Fixes

* **api:** give direct document connections an authenticated context ([e1c4103](https://github.com/Nodeira/nodeira/commit/e1c41030b266478f1e7c0d3e253fc97a90dfa924))
* **api:** put attachments behind authentication ([544cb50](https://github.com/Nodeira/nodeira/commit/544cb504db4b48178e0e23295c0cc54935e911e8))


### Features

* **mobile:** receive reminders over the notifications WebSocket ([2604fd3](https://github.com/Nodeira/nodeira/commit/2604fd3d2fe06bccb8fc015db234c1e8efca1844))

# [1.15.0](https://github.com/Nodeira/nodeira/compare/v1.14.3...v1.15.0) (2026-08-09)


### Bug Fixes

* **ci:** make the secret scan and API tests actually pass ([b1fcf86](https://github.com/Nodeira/nodeira/commit/b1fcf86383f1729e16a505bde8ab21b3b9fc6098))
* slim the runtime image and stop the CLI dumping raw Yjs bytes ([3ca2ed0](https://github.com/Nodeira/nodeira/commit/3ca2ed0ebbbee23e3664daf5d49b3f82059cceaa))


### Features

* **mobile:** serve Home, Recents, Graph and Canvases from an offline cache ([b418c49](https://github.com/Nodeira/nodeira/commit/b418c4940267893f6bef9b7c52b5b57fe9f4c90c))
* **web:** add vault sharing and user management ([243be67](https://github.com/Nodeira/nodeira/commit/243be67a00d2eea863b1d16d7d5033c7dff19323))

## [1.14.3](https://github.com/Nodeira/nodeira/compare/v1.14.2...v1.14.3) (2026-08-09)


### Bug Fixes

* **mobile:** restore note creation, add note management, and harden release builds ([47b4a19](https://github.com/Nodeira/nodeira/commit/47b4a19ce5480a086742433aad6d00ae7121a0a9))

## [1.14.2](https://github.com/Nodeira/nodeira/compare/v1.14.1...v1.14.2) (2026-08-09)


### Bug Fixes

* **docker:** repair the image build so releases publish again ([9b3af23](https://github.com/Nodeira/nodeira/commit/9b3af239ed1c691eb6746dcab1fbb2017c2e2489))

## [1.14.1](https://github.com/Nodeira/nodeira/compare/v1.14.0...v1.14.1) (2026-08-09)


### Bug Fixes

* **desktop:** publish stable-named artifacts and stop losing the Windows build ([3eac864](https://github.com/Nodeira/nodeira/commit/3eac864df1697f46bf6e494a2d381ec04e5da682))

# [1.14.0](https://github.com/Nodeira/nodeira/compare/v1.13.1...v1.14.0) (2026-08-08)


### Bug Fixes

* **api:** rate limiting, SSRF hardening, config fail-fast, and real secret scanning ([a1b12d2](https://github.com/Nodeira/nodeira/commit/a1b12d24155b3a991ba5bf33e274dd5d6dd1787b))
* **web:** refcount Yjs contexts and stop leaking sockets, docs and databases ([ec3cdf3](https://github.com/Nodeira/nodeira/commit/ec3cdf3e973f0db2b6cdeb6250041886e6a9c124))


### Features

* **api:** enforce multi-user access through vault membership ([9784127](https://github.com/Nodeira/nodeira/commit/9784127cc7e6f55e0da7256530cd350d3726ccaa))


### Performance Improvements

* **web:** drop the 3.7 MB icon chunk and split the graph view out of the bundle ([0b96fc3](https://github.com/Nodeira/nodeira/commit/0b96fc3de09087e1ca52922ec3d889016fbcd6c0))

## [1.13.1](https://github.com/Nodeira/nodeira/compare/v1.13.0...v1.13.1) (2026-08-08)


### Bug Fixes

* **api:** restore API-token auth, stop silent sync data loss, and unblock DI tests ([e695499](https://github.com/Nodeira/nodeira/commit/e695499b7c61c232b458c5b31ba49840a411046f))

# [1.13.0](https://github.com/Nodeira/nodeira/compare/v1.12.1...v1.13.0) (2026-08-08)


### Features

* **desktop:** user-rebindable global shortcuts for new note / quick note ([3e54d92](https://github.com/Nodeira/nodeira/commit/3e54d921dc00922850b548164085a98b131775c8))

## [1.12.1](https://github.com/Nodeira/nodeira/compare/v1.12.0...v1.12.1) (2026-07-26)


### Bug Fixes

* **sync:** stop deleted notes from being resurrected as ghosts, harden UI against stale note ids ([c243b20](https://github.com/Nodeira/nodeira/commit/c243b20a469d561ca26b59fadcec272de4f298f0))

# [1.12.0](https://github.com/Nodeira/nodeira/compare/v1.11.1...v1.12.0) (2026-06-24)


### Features

* **api:** add migration for reminders, devices, and folder nesting ([cd229c4](https://github.com/Nodeira/nodeira/commit/cd229c428c9a850c09f486ccc89d4b44b3f19b89))
* **mobile:** add app icon, fix editor status-bar overlap, login logo ([ff36121](https://github.com/Nodeira/nodeira/commit/ff361217275275475765fa5aaeec47a16e167263))

## [1.11.1](https://github.com/Nodeira/nodeira/compare/v1.11.0...v1.11.1) (2026-06-24)


### Bug Fixes

* **desktop:** add author field so Squirrel maker can build ([fa741ed](https://github.com/Nodeira/nodeira/commit/fa741eda264ed372673a021b0936109358a617a2))

# [1.11.0](https://github.com/Nodeira/nodeira/compare/v1.10.0...v1.11.0) (2026-06-23)


### Features

* nested folders, resizable web panels, and mobile M3 polish ([cf53319](https://github.com/Nodeira/nodeira/commit/cf5331951f929d4848292235e7a589d65a255a0a))

## [1.8.1](https://github.com/Nodeira/nodeira/compare/v1.8.0...v1.8.1) (2026-06-19)


### Bug Fixes

* ci fix ([31f9161](https://github.com/Nodeira/nodeira/commit/31f9161c8f7baadb4f181e917743d07bb9ef4cea))

# [1.8.0](https://github.com/Nodeira/nodeira/compare/v1.7.0...v1.8.0) (2026-06-19)


### Features

* **mobile:** f-droid distribution via per-abi signed apks ([900917c](https://github.com/Nodeira/nodeira/commit/900917c47b4e9109e44303107ec212110d6ed01b))
* **mobile:** menu drawer, reminder editor, and create-new sheet ([dce1bde](https://github.com/Nodeira/nodeira/commit/dce1bde1e8b55015706cf09f7ca8b62a602e2f46))

# [1.7.0](https://github.com/Nodeira/nodeira/compare/v1.6.8...v1.7.0) (2026-06-17)


### Features

* notifications and reminders ([b688ba2](https://github.com/Nodeira/nodeira/commit/b688ba25e506915bf5909d928ee54d589b0524d3))
* **web:** show canvases as tabs, plus assorted branch fix-ups ([58a3f3d](https://github.com/Nodeira/nodeira/commit/58a3f3d1350051e9d7947546307a4b2781b9a61a))

## [1.6.8](https://github.com/Nodeira/nodeira/compare/v1.6.7...v1.6.8) (2026-05-31)


### Bug Fixes

* only building android ([228a488](https://github.com/Nodeira/nodeira/commit/228a488448d9417463ebc921b43299aaa76acef3))

## [1.6.7](https://github.com/Nodeira/nodeira/compare/v1.6.6...v1.6.7) (2026-05-31)


### Bug Fixes

* eas missing info ([d9dfb14](https://github.com/Nodeira/nodeira/commit/d9dfb149df3fff920be8007678d5bc738f04fb59))

## [1.6.6](https://github.com/Nodeira/nodeira/compare/v1.6.5...v1.6.6) (2026-05-31)


### Bug Fixes

* more react version tweaking ([f18b709](https://github.com/Nodeira/nodeira/commit/f18b709b061330a9370d8dd5b481c84d6e1f5159))

## [1.6.5](https://github.com/Nodeira/nodeira/compare/v1.6.4...v1.6.5) (2026-05-31)


### Bug Fixes

* **db:** squash migrations and add early-dev warning to README ([7469c33](https://github.com/Nodeira/nodeira/commit/7469c334edfb711b2c16e827ef0418c096e93955))

## [1.6.4](https://github.com/Nodeira/nodeira/compare/v1.6.3...v1.6.4) (2026-05-31)


### Bug Fixes

* case fix for ghcr ([e84ce6d](https://github.com/Nodeira/nodeira/commit/e84ce6d320cb5d21ddd1df715c62454fd6b6eabc))

## [1.6.3](https://github.com/Nodeira/nodeira/compare/v1.6.2...v1.6.3) (2026-05-31)


### Bug Fixes

* another ci docker build fix ([31214c7](https://github.com/Nodeira/nodeira/commit/31214c73168abf85b312fe1761dd64b7bd4e9825))

## [1.6.2](https://github.com/Nodeira/nodeira/compare/v1.6.1...v1.6.2) (2026-05-31)


### Bug Fixes

* another ci fix ([5d3ff64](https://github.com/Nodeira/nodeira/commit/5d3ff64a6ca37c223368086b4bf707f7cd7e0509))

## [1.6.1](https://github.com/Nodeira/nodeira/compare/v1.6.0...v1.6.1) (2026-05-30)


### Bug Fixes

* **ci:** rebuild fs-xattr for macOS DMG, consolidate EAS platforms ([89c8557](https://github.com/Nodeira/nodeira/commit/89c8557cddc44fd8157dba63e0f0a8809b281568))

# [1.6.0](https://github.com/Nodeira/nodeira/compare/v1.5.0...v1.6.0) (2026-05-30)


### Bug Fixes

* **mobile:** resolve typecheck errors in CanvasView and config ([402e8ca](https://github.com/Nodeira/nodeira/commit/402e8caf5b93d16f7879fcff7d649cada5df3cdc))
* resolve CI typecheck and build failures ([7bfec14](https://github.com/Nodeira/nodeira/commit/7bfec14cc53d08fb6113545b710b727addadba09))


### Features

* adding canvas, mobile build ([e4643c4](https://github.com/Nodeira/nodeira/commit/e4643c46242171235e87c659aa57222628770c21))

# [1.5.0](https://github.com/Nodeira/nodeira/compare/v1.4.2...v1.5.0) (2026-05-20)


### Features

* auth files, basic cli addition ([0553bdb](https://github.com/Nodeira/nodeira/commit/0553bdbf3e3550460f3ab9971e97476e4395509f))

## [1.4.2](https://github.com/Nodeira/nodeira/compare/v1.4.1...v1.4.2) (2026-05-10)


### Bug Fixes

* changing to not shamefully hoise ([f73a30c](https://github.com/Nodeira/nodeira/commit/f73a30cc9e6ab893ff8522c2f25883489caeb6c3))

## [1.4.1](https://github.com/Nodeira/nodeira/compare/v1.4.0...v1.4.1) (2026-05-10)


### Bug Fixes

* updating package description, ci fixes ([a768ab5](https://github.com/Nodeira/nodeira/commit/a768ab5a0e4b12f0cd9de4ab0dc48404c22e1dd1))

# [1.4.0](https://github.com/Nodeira/nodeira/compare/v1.3.0...v1.4.0) (2026-05-10)


### Bug Fixes

* fix build command ([bacfaf0](https://github.com/Nodeira/nodeira/commit/bacfaf04e1db5cd985154aa182d03f384aa66a7c))
* removing hardcoded version ([6651215](https://github.com/Nodeira/nodeira/commit/6651215afdc5471a4152deb626030ef287891cde))


### Features

* initial electron desktop application ([11ac522](https://github.com/Nodeira/nodeira/commit/11ac5227902b128913f7b48aa31173241765eaf4))

# [1.3.0](https://github.com/Nodeira/nodeira/compare/v1.2.1...v1.3.0) (2026-05-09)


### Bug Fixes

* migration fix ([55754e5](https://github.com/Nodeira/nodeira/commit/55754e5974c688906f4bdd7354190970ec834ac5))
* setup flow fix ([8cc176a](https://github.com/Nodeira/nodeira/commit/8cc176afeb86cdbffc0804618e30a2a1b5d79549))
* updating docs, fixing setup init ([54a9531](https://github.com/Nodeira/nodeira/commit/54a953120b6ac81f1f13b0614ff37eb4fb707aee))


### Features

* adding in jwt authentication ([9708d8d](https://github.com/Nodeira/nodeira/commit/9708d8de7da0e433db248bc1db51b66b4087cd19))

## [1.2.1](https://github.com/Nodeira/nodeira/compare/v1.2.0...v1.2.1) (2026-05-04)


### Bug Fixes

* fixing the migration adding screenshots and tests ([c570541](https://github.com/Nodeira/nodeira/commit/c57054132673ceec7d3ff4c02e008c2244f3e5c8))

# [1.2.0](https://github.com/Nodeira/nodeira/compare/v1.1.7...v1.2.0) (2026-05-04)


### Features

* adding in right click menus, some other tweaks ([cbdd88b](https://github.com/Nodeira/nodeira/commit/cbdd88b7e8e659c92201e849dab79a8c48d5c757))
* adding initial plugin loader and arch ([1555781](https://github.com/Nodeira/nodeira/commit/1555781d945efeaf4ebe2608455e08fc468ef937))

## [1.1.7](https://github.com/Nodeira/nodeira/compare/v1.1.6...v1.1.7) (2026-05-01)


### Bug Fixes

* adding stub for helmet, updating docker compose example, fixing frontend connection ([e501e47](https://github.com/Nodeira/nodeira/commit/e501e47632bfe947f4a4fa463c9c3a63a49d843e))
* lowercasing the repo name because for some reason I did uppercase ([3d97283](https://github.com/Nodeira/nodeira/commit/3d972835e1c0295bb5797ab46390e19a6ae75a93))

## [1.1.6](https://github.com/Nodeira/nodeira/compare/v1.1.5...v1.1.6) (2026-05-01)


### Bug Fixes

* docker image build fix ([b9a5fa9](https://github.com/Nodeira/nodeira/commit/b9a5fa9261a50e9367217358aa5fad7678f7fe63))

## [1.1.5](https://github.com/Nodeira/nodeira/compare/v1.1.4...v1.1.5) (2026-05-01)


### Bug Fixes

* cleanup and update deps ([fd8c272](https://github.com/Nodeira/nodeira/commit/fd8c2722a4b251e0541732129786b2c36edd0606))
* pin turbo version, clean up ci tasks ([6d9290e](https://github.com/Nodeira/nodeira/commit/6d9290e11e0bea26e47e030e1d348b4b54729b87))

## [1.1.4](https://github.com/Nodeira/nodeira/compare/v1.1.3...v1.1.4) (2026-04-30)


### Bug Fixes

* generating initial db migration ([e1582ec](https://github.com/Nodeira/nodeira/commit/e1582ece8174d2a0a0fe853515b0cc93dcc835f8))

## [1.1.3](https://github.com/Nodeira/nodeira/compare/v1.1.2...v1.1.3) (2026-04-30)


### Bug Fixes

* fix docs build ([592727b](https://github.com/Nodeira/nodeira/commit/592727baf78353c340a02086ecfe19a5013fa88e))

## [1.1.2](https://github.com/Nodeira/nodeira/compare/v1.1.1...v1.1.2) (2026-04-30)


### Bug Fixes

* tests errors fix ([746615e](https://github.com/Nodeira/nodeira/commit/746615eeed9c1905a56f10383548201ed70f7946))

## [1.1.1](https://github.com/Nodeira/nodeira/compare/v1.1.0...v1.1.1) (2026-04-29)


### Bug Fixes

* fixing route gitignore and more checks ([470117e](https://github.com/Nodeira/nodeira/commit/470117e86bf3b231b1761eb964b30c6d2de19807))

# [1.1.0](https://github.com/Nodeira/nodeira/compare/v1.0.2...v1.1.0) (2026-04-29)


### Bug Fixes

* not forcing pnpm version ([c50f571](https://github.com/Nodeira/nodeira/commit/c50f5719bc5f07677f201f142f0f477fd5821065))


### Features

* switch from bun to pnpm ([068ae6a](https://github.com/Nodeira/nodeira/commit/068ae6af07533319927375a290a03631d470bf01))

## [1.0.2](https://github.com/Nodeira/nodeira/compare/v1.0.1...v1.0.2) (2026-04-29)


### Bug Fixes

* removing eslint from dockerfile ([97bd70e](https://github.com/Nodeira/nodeira/commit/97bd70e4f523c94ab7eea00ab8e3e1f9dff66be8))

## [1.0.1](https://github.com/Nodeira/nodeira/compare/v1.0.0...v1.0.1) (2026-04-29)


### Bug Fixes

* remove web from dockerignore ([2e84d36](https://github.com/Nodeira/nodeira/commit/2e84d36d2077f3c4834abe47e1d0cb50ca6db30e))

# 1.0.0 (2026-04-29)


### Bug Fixes

* another tweak to semantic release ([c5c40e6](https://github.com/Nodeira/nodeira/commit/c5c40e6d5d59dc67a9df34496639dffeec9c29ce))
* few tweaks to get release running ([ec942db](https://github.com/Nodeira/nodeira/commit/ec942db47de8a2b4b88ece6a0d94d51a70652e1e))
* precommit setup and format, fixes for semantic-release ([860e57f](https://github.com/Nodeira/nodeira/commit/860e57fd7258b362f105f1d3ef97eed2ea8f2c02))


### Features

* initial POC complete, server and webui ([8acee33](https://github.com/Nodeira/nodeira/commit/8acee33ed6459b9d2534cce660b8e165df9c7280))
