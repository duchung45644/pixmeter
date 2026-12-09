# Capture

Press `8` or click **Capture Screenshot**. The screen freezes, the Pixmeter UI hides, and a bar appears at the bottom with the capture modes. `Esc` closes the capture at any point.

## Modes

| Mode                     | What it captures                                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Element**              | Pick an element with the inspector (click it; `Esc` cancels). The capture is cropped to the element and opens framed with padding. |
| **Capture area**         | Active right away: drag to select an area.                                                                                         |
| **Capture visible area** | The visible part of the page.                                                                                                      |

## After selecting an area

A small bar next to the selection offers:

- **Copy**: copies the image to the clipboard.
- **Save**: downloads it as a PNG file.
- **Markup capture**: opens the image in the editor to annotate it.

## The editor

Visible-area and element captures open straight in the editor. Its bar has:

- **Copy** and **Save**.
- **Markup**: turns the drawing tools on or off.
- **Padding**: `0`, `16`, `32` or `64` pixels of frame around the image. With padding, pick a backdrop: two gradients, light or dark.

Drawing tools, each with its key:

| Tool          | Key |
| ------------- | --- |
| **Pen**       | `P` |
| **Arrow**     | `A` |
| **Rectangle** | `R` |
| **Highlight** | `H` |
| **Text**      | `T` |

Pick one of six colors and one of three stroke sizes. With **Text**, click to place the text, type, and press `Enter`. **Undo (Ctrl+Z)** removes the last mark.

The copy and save buttons show **Copied**, **Saved** or **Failed** for a moment.

## Copy and save

- **Copy** needs a secure page (HTTPS). On other pages the button says **Copy needs HTTPS — use Save**. If the browser refuses clipboard access, Pixmeter asks for the optional clipboard permission once.
- **Save** downloads the PNG through the browser's normal download.
