# SkillQ
A browser-based skill monitor for EVE Online.

[![Login with EVE Online](./img/ssologin.png)](https://skillq.net/login-check)

### What is SkillQ?
SkillQ lets you monitor all your EVE Online characters in one place from any browser.

**Everything is stored locally in your browser.** SkillQ does not run a backend database or user-account system. Your character data, wallet history, plans, notes, and settings are stored in your browser using IndexedDB and localStorage, with no SkillQ server-side database. Share links explicitly include the snapshot sections you choose. Logging out clears SkillQ data from that browser.

### Example screenshots:

Current dark-theme interface with demo character data.

#### Dashboard

![Dashboard](./img/skillq_dash.png)

#### Character tabs

Click a screenshot to view it full size.

<table>
  <tr>
    <td width="33%" valign="top">
      <strong>Overview</strong><br>
      <a href="./img/skillq_example.png"><img src="./img/skillq_example.png" alt="Character overview tab" width="100%"></a>
    </td>
    <td width="33%" valign="top">
      <strong>Wallet</strong><br>
      <a href="./img/skillq_wallet.png"><img src="./img/skillq_wallet.png" alt="Character wallet tab" width="100%"></a>
    </td>
    <td width="33%" valign="top">
      <strong>Train</strong><br>
      <a href="./img/skillq_train.png"><img src="./img/skillq_train.png" alt="Character train tab" width="100%"></a>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <strong>Plan</strong><br>
      <a href="./img/skillq_plan.png"><img src="./img/skillq_plan.png" alt="Character plan tab" width="100%"></a>
    </td>
    <td width="33%" valign="top">
      <strong>Clones</strong><br>
      <a href="./img/skillq_clones.png"><img src="./img/skillq_clones.png" alt="Character clones tab" width="100%"></a>
    </td>
    <td width="33%" valign="top">
      <strong>Notes</strong><br>
      <a href="./img/skillq_notes.png"><img src="./img/skillq_notes.png" alt="Character notes tab" width="100%"></a>
    </td>
  </tr>
</table>

---

### Features

- **Multi-character dashboard**: view all your characters on one page with live training countdowns and wallet balances
- **Skill overview**: browse every trained skill grouped by category, with queue and training-in-progress highlights
- **Skill queue**: see the full active queue with UTC finish times and SP/hour rates; optimize queued skills by training time while keeping prerequisites in order, and copy the result for in-game import
- **Training advisor**: compare estimated training times to level V using your attributes and implants, with an export option
- **Neural remap recommendations (Train tab)**: compare current and optimized attributes for your active queue; estimates assume Omega training rates and do not account for remap cooldown or availability
- **Skill injector estimates (Train tab)**: estimate large skill injectors needed to finish the queue after applying unallocated SP
- **Skill planning (Plan tab)**: search ships and items, inspect prerequisites and ship mastery levels, and build a saved per-character plan with an optimized queue you can export
- **Clones and implants (Clones tab)**: view active and jump clones, their locations, and installed implants
- **Booster detection and badges**: inferred training boosters with queue row badges for affected skills and character-level booster status in header/card views
- **Queue expiry badges**: highlights for queue ending within 24 hours, ending within 7 days, and recent no-active-training states
- **Wallet journal**: up to 30 days of wallet transactions with party name resolution
- **Per-character notes**: keep local reminders and plans for each character, with encrypted backup support and explicit opt-in sharing
- **Character groups and ordering**: organise characters into named groups and sort by SP, ISK, queue finish time, or a custom order
- **Shareable character links**: generate a signed, compressed share URL that lets anyone view a snapshot of your skills and queue (see Shares below)
- **Encrypted backups**: export characters, refresh tokens, and local settings into a password-protected backup zip and import it later
- **Fully local storage**: uses IndexedDB and localStorage; no SkillQ account or server-side database required
- **Dark / light / system theme**: choose your preferred colour scheme from Settings
- **Restricted or fluid layout**: width-limited dashboard with up to three card columns, or fluid full-width mode

---

### Shares

SkillQ can generate a snapshot link from a character overview page.

> **Important share caveats**
>
> - **Snapshot-based**: the share represents one point in time, not a live feed.
> - **Queue cap**: only the first 25 queue entries are included in the share payload.
> - **Completed queue rows are hidden from the queue table** on shared pages.
> - **Completed queue progress is folded into Shared Skills levels** (example: if snapshot shows III but queued IV has already finished by view time, Shared Skills shows IV as completed).
> - **Notes are private by default**: the Notes share checkbox starts off and must be explicitly enabled for each link.
> - **Expiry**: shares expire after 30 days.
> - **Corporation binding**: shares invalidate if the character changes corporations.
> - **Compact links**: new links (`skillq.net#...`) pack the whole snapshot into one compressed block. Skills and implants are stored by position in fixed lists, clone locations as IDs, and queue times are predicted from skill rank and attributes. Omitting Jump Clones can reduce link length further; the size depends on the selected data. **Copy for Forums** copies the link as `[Name – SkillQ](link)`, which the EVE forums and Discord show as just the character name.
> - **Tampering warning**: URL data can be edited by a user, so treat shared data as informational.

---

### Encrypted Backups

SkillQ can export your local browser state to an encrypted backup zip from **Settings**.

What is included:

- Logged-in characters and their refresh tokens
- Active character selection
- Per-character notes
- SkillQ settings (theme, layout, manage/group/order settings)
- Saved per-character skill plans and local UI state stored under `skillq:` localStorage keys

How it works:

- You choose a backup password during export
- Backup payload is encrypted in-browser before download
- Import decrypts in-browser using your password and restores data locally

Important backup caveats:

- If you lose the backup password, the backup cannot be recovered
- Import currently **merges** backup data into your current local SkillQ data
- Cached character data and wallet history are not included; current data is fetched again from ESI
- A wrong password or tampered backup will fail safely during import
