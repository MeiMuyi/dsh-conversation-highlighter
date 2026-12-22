# dsh-conversation-highlighter

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin
that marks selected text in your chat with color fills or wavy underlines — a
highlighter pen for conversations, with a searchable list of every mark.

![Conversation highlighter UI with filled and wavy marks and the mark actions popover](docs/preview.png)

- **6 colors**: yellow, green, blue, red, orange, purple.
- **Two styles**: filled highlight, or wavy underline in the same color.
- **Per-session persistence**: markers survive reload, history paging, and app
  restarts; renaming a conversation keeps them.
- **Search & jump**: the left sidebar's **Highlights** panel lists every mark
  across conversations; each row shows when it was made, and the search box
  matches either the highlighted text or its timestamp. Click one to open its
  conversation and scroll to it.
- **Light and dark themes** each have tuned palettes (opaque marker with dark ink
  on dark).
- Chinese and English UI copy.

## Requirements

- DeepSeek Harness **0.2.2-rc.3** or newer (the Client surfaces this plugin uses
  changed across releases; older or newer versions may not work).
- Desktop or Web build.

## Install

### From this repository (local folder)

1. Clone the repository somewhere permanent:

   ```sh
   git clone https://github.com/MeiMuyi/dsh-conversation-highlighter.git
   ```

2. In DSH open **Settings → Plugins → Add plugin** and select the cloned folder
   (the one containing `package.json`).
3. Confirm the new row in Plugins, then restart DSH (or reload the Web app) so
   the client module is loaded.

### Update

Pull the repository and restart DSH.

## Plugin market index

This repository publishes a DSH **plugin market index** so the plugin can be
installed from **Plugins → Discover**:

```
https://raw.githubusercontent.com/MeiMuyi/dsh-conversation-highlighter/main/market-index.json
```

In DSH open **Plugins → Discover → Index sources → Add index source**, paste the
URL, then install **Conversation highlighter** from that index. Friends can add
the same URL.

> If your DSH has no **Discover** tab, enable the optional `plugin-market` bundle
> in your profile first; the market is index-driven and off by default in some
> compositions.

The index pins an exact Git commit. After changing the plugin, update
`versions[0].source.commit` (and `publishTimestamp`) in `market-index.json` and
push again, or add a new version entry.

## Usage

1. Select text in a **settled** assistant or user message. A palette pops up
   below the selection:
   - **填充 / Fill** row — click a colored dot for a filled highlight.
   - **波浪 / Wavy** row — click a squiggle for that color's wavy underline.
   - **复制 / Copy** — the trailing button on the Fill row copies the selected
     text to the clipboard and shows a brief "Copied" confirmation.
2. Click an existing mark to recolor it, switch between fill/wavy, remove it, or
   clear every highlight in that conversation.
3. A **Clear conversation highlights** control also appears in the composer dock
   while the conversation has marks. It never clears highlights in other
   conversations.
4. The **Highlights** entry in the left sidebar opens a searchable list of every
   mark; click a result to jump to it.

## Where highlights are stored

Highlights are written by the plugin's Host half to a durable JSON file:

- Default: `~/.dsh-highlights/highlights.json`
- Override with the `DSH_HIGHLIGHTER_FILE` environment variable, e.g. on Windows
  `E:\MY-HIGHLIGHTS\highlights.json`.

The file is separate from the app data, so reinstalling or clearing DSH does not
delete it. The browser also keeps a local mirror; if the app data was cleared,
the next start restores from the file and re-seeds the mirror.

## Notes and limitations

- Only settled text can be marked: streaming or interrupted assistant text, tool
  output, and controls are excluded, matching the Chat surface.
- Marks are anchored to the conversation (session) and message node, not to the
  conversation title.
- Jumping to a mark in not-yet-loaded history pages older messages a few times;
  unusually deep history may not land.
- The plugin shares no model-facing behavior and adds no network calls beyond the
  local DSH Host.

## Compatibility

Built and tested against DSH `0.2.2-rc.3`. The plugin uses
`ctx.connection.rpc`, `ctx.slots`, `ctx.uiWorkspace`, and the Chat
`data-*` anchors; breaking changes in those surfaces can require updates.

## License

[MIT](./LICENSE)
