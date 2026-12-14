# appearance-fonts Specification

## Purpose

Lets each user choose the fonts funny renders its interface, chat reading text, code and terminals with, from a bundled catalog or from the fonts installed on their own computer.

## Requirements

### Requirement: Four font slots

The client SHALL offer four font choices in Settings > Appearance: **interface** (menus, labels, controls), **reading** (chat messages and rendered markdown), **code** (editors, diffs, code blocks) and **terminal** (terminal panes). The reading slot SHALL follow the interface choice and the terminal slot SHALL follow the code choice until the user sets them.

#### Scenario: Terminal follows code by default

- **WHEN** a user who never set a terminal font changes the code font to Fira Code
- **THEN** editors, diffs and terminals all render in Fira Code

#### Scenario: Terminal set on its own

- **WHEN** the user sets the terminal font to a Nerd Font and the code font to JetBrains Mono
- **THEN** terminals render in the Nerd Font and editors and diffs in JetBrains Mono

#### Scenario: Reading font

- **WHEN** the user sets the reading font to Literata
- **THEN** agent messages and rendered markdown use Literata, while menus and labels keep the interface font, and code inside a message keeps the code font

### Requirement: Bundled catalog

The client SHALL offer a curated catalog of bundled fonts in every slot it suits (sans fonts for interface and reading, a serif for reading, monospace fonts for code and terminal), plus a **Theme** choice (the active theme's font) and a **System** choice (the platform's default UI or monospace font). A bundled font SHALL be downloaded only when a slot uses it, and SHALL be available without a network connection to anything other than the funny server.

#### Scenario: Unused fonts are not downloaded

- **WHEN** a user loads funny with only the default fonts selected
- **THEN** no file of any other catalog font is requested

#### Scenario: Choosing a catalog font

- **WHEN** the user picks a catalog font for a slot
- **THEN** its file is fetched from the funny server and the slot renders in it without reloading the page

### Requirement: Installed fonts

The client SHALL let a user choose any font family installed on their computer for any slot:

- in the desktop app, from a list of the system's font families, without a permission prompt;
- in a browser that can list local fonts, from that list, after the user asks for it and grants the browser's permission;
- otherwise, by typing a family name.

The list SHALL be searchable. A refused permission SHALL leave the catalog and the typed name usable and SHALL say that the list is unavailable.

#### Scenario: Browser permission granted

- **WHEN** a user in a Chromium browser opens the font picker, asks to show installed fonts and grants the permission
- **THEN** the picker lists the installed font families, searchable by name

#### Scenario: Browser permission refused

- **WHEN** the user refuses the permission
- **THEN** the picker shows the catalog and a field to type a family name, and a note that installed fonts cannot be listed

#### Scenario: Browser with no font list

- **WHEN** a user in Firefox types "Fira Code" in the picker
- **THEN** the slot uses Fira Code if it is installed on that computer

#### Scenario: Desktop app

- **WHEN** a user of the desktop app opens the font picker
- **THEN** the system's font families are listed with no permission prompt

### Requirement: Missing fonts fall back

A chosen font that is not available on the current computer SHALL fall back to the slot's default font, and the settings SHALL say that the chosen font is not installed here. Font choices are stored per device.

#### Scenario: Font missing on another computer

- **WHEN** a user chose "Berkeley Mono" for code and the font is not installed on the current computer
- **THEN** code renders in the default monospace font and the code font setting shows that Berkeley Mono is not installed on this computer

### Requirement: Code and terminal fonts are monospace

The client SHALL refuse a proportional font for the code and terminal slots, telling the user why, and SHALL keep the previous choice.

#### Scenario: Proportional font for code

- **WHEN** the user picks Arial for the code font
- **THEN** the choice is refused with a message that the code font must be monospace, and the previous code font stays

### Requirement: Font preview

The font picker SHALL show each font name rendered in that font, and the code and terminal pickers SHALL include a sample that shows confusable characters (such as `0O 1lI`).

#### Scenario: Preview in the list

- **WHEN** the user opens the reading font picker
- **THEN** every listed font name is drawn in its own typeface

### Requirement: Code ligatures

The client SHALL offer a code ligatures switch, off by default, that turns programming ligatures on or off in editors, diffs and code blocks at once. Terminals SHALL render without ligatures whatever the switch says, so each column holds one character.

#### Scenario: Ligatures on

- **WHEN** the user turns ligatures on with Fira Code as the code font
- **THEN** sequences such as `=>` and `!=` render as ligatures in editors, diffs and code blocks

#### Scenario: Terminal ignores ligatures

- **WHEN** ligatures are on and the terminal font is Fira Code
- **THEN** `=>` in a terminal renders as two characters in two columns

### Requirement: Rendered text lines up once a font loads

Editors and terminals SHALL re-measure their characters when the font they use finishes loading or changes, so the cursor, selection and column positions match the text drawn.

#### Scenario: Font loads after the terminal opened

- **WHEN** a terminal opens before its chosen font has downloaded and the font then loads
- **THEN** the terminal re-measures, and the cursor sits on the character it is at

#### Scenario: Font changed while an editor is open

- **WHEN** the user changes the code font with an editor open
- **THEN** the editor redraws in the new font with its cursor and selection aligned

### Requirement: Existing choices keep working

Font choices saved before this change SHALL keep the same font after it.

#### Scenario: Saved bundled choice

- **WHEN** a user who had chosen "JetBrains Mono" and "Noto Sans" loads the new version
- **THEN** code still renders in JetBrains Mono and the interface in Noto Sans, and the new reading and terminal slots follow them
