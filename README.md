# Sunbird plugins

Plugins for [Sunbird](https://github.com/sunbird-tools/sunbird), the plugin loader for Discord Phoenix.

| Plugin | What it does |
|---|---|
| [`voice-channel-users`](plugins/voice-channel-users) | Shows who is in voice like normal Discord: each busy voice channel with its people when you hover a server icon, and profile pictures at the end of each voice channel's row (row pictures on Windows only). Profile pictures, names or a count. |
| [`paste-as-text`](plugins/paste-as-text) | Sends long text as normal messages instead of a `message.txt` file, split to fit Discord's 2,000-character limit (4,000 with Nitro). Desktop only. |
| [`quest-completer`](plugins/quest-completer) | Completes enrolled video and activity Quests from a panel above your account row. Off by default; it breaks Discord's Terms of Service. |

## Install

Add this repository once, and Sunbird lists these plugins in its catalog and keeps them up to date:

1. Open Discord through Sunbird and go to **Settings → Sunbird → Plugin Catalog**.
2. Press **+ Repository** and paste:

   ```
   https://raw.githubusercontent.com/GautamMIH/sunbird-plugins/main/index.json
   ```

3. Install the plugins you want from the catalog.

To install one plugin without the repository, use **+ URL** in **Settings → Sunbird → Plugins** with its link, for example `https://raw.githubusercontent.com/GautamMIH/sunbird-plugins/main/dist/voice-channel-users.js`. Plugins installed that way don't update on their own.

After installing `voice-channel-users`, restart Discord once so it sees who is already in voice.

## Building

Each plugin is TypeScript in `plugins/<name>/`: `manifest.ts` for its name, version and permissions, and `src/index.ts` for its code. To build them into `dist/` and update `index.json`:

```sh
npm install
npm run build
```

Bump the `version` in a plugin's `manifest.ts` before building, then commit `dist/` and `index.json`. Sunbird offers the update to everyone who installed it from this repository.
