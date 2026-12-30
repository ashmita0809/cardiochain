---
name: CardioChain
description: A gateway console printed as a 12-lead ECG printout that keeps printing, with every verdict stamped under the second it judged.
colors:
  paper: "#FFF4F0"
  paper-2: "#FBE7E1"
  field-paper: "#FFFBF9"
  grid-minor: "#F6D2CA"
  grid-major: "#EBA195"
  ink: "#1B1717"
  ink-2: "#5A4542"
  ink-3: "#7A605B"
  rule: "#DDB0A6"
  stamp: "#B42318"
  stamp-ink: "#FFF4F0"
  pass: "#17663F"
  pen: "#2741A8"
  pen-wash: "#E6E8F6"
  caution: "#8A5A00"
  caution-wash: "#FBEBC8"
  carbon: "#1B1717"
  carbon-2: "#241F1E"
  carbon-rule: "#3E3533"
  carbon-rule-2: "#574A47"
  carbon-text: "#F3E3DE"
  carbon-dim: "#B9A29C"
  carbon-dim-2: "#9A847F"
  carbon-red: "#FF6B57"
  carbon-red-fill: "#C7301F"
  carbon-amber: "#F2B33D"
  carbon-green: "#6FD49B"
typography:
  display:
    fontFamily: "Archivo, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "88px"
    fontWeight: 520
    lineHeight: 0.86
    letterSpacing: "-0.02em"
    fontVariation: "'wdth' 72"
    fontFeature: "'tnum' 1"
  display-sheet:
    fontFamily: "Archivo, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "64px"
    fontWeight: 640
    lineHeight: 0.95
    letterSpacing: "-0.02em"
    fontVariation: "'wdth' 78"
  headline:
    fontFamily: "Archivo, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "30px"
    fontWeight: 650
    lineHeight: 1.15
    letterSpacing: "-0.01em"
    fontVariation: "'wdth' 88"
  statement:
    fontFamily: "Archivo, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "25px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "0.015em"
    fontVariation: "'wdth' 72"
  gate-code:
    fontFamily: "Archivo, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "26px"
    fontWeight: 650
    lineHeight: 1
    fontVariation: "'wdth' 78"
  title:
    fontFamily: "Archivo, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.3
  body:
    fontFamily: "Archivo, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "'tnum' 1"
  label:
    fontFamily: "Archivo, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 650
    lineHeight: 1.3
    letterSpacing: "0.09em"
  mono:
    fontFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "0.86em"
    fontWeight: 400
    letterSpacing: "0"
  stamp:
    fontFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "12px"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "0.03em"
rounded:
  hairline: "2px"
  led: "50%"
spacing:
  mm: "4px"
  tight: "10px"
  row: "14px"
  gutter: "24px"
  region: "28px"
  column: "40px"
components:
  button:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.hairline}"
    padding: "0 16px"
    height: "38px"
  button-hover:
    backgroundColor: "{colors.paper-2}"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.hairline}"
    padding: "0 16px"
    height: "38px"
  button-primary-hover:
    backgroundColor: "#3A3130"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.stamp}"
    rounded: "{rounded.hairline}"
    height: "38px"
  button-danger-hover:
    backgroundColor: "{colors.stamp}"
    textColor: "{colors.stamp-ink}"
  button-pen:
    backgroundColor: "transparent"
    textColor: "{colors.pen}"
    rounded: "{rounded.hairline}"
    height: "38px"
  button-pen-hover:
    backgroundColor: "{colors.pen-wash}"
  button-small:
    padding: "0 11px"
    height: "30px"
  stamp-solid:
    backgroundColor: "{colors.stamp}"
    textColor: "{colors.stamp-ink}"
    typography: "{typography.stamp}"
    rounded: "{rounded.hairline}"
    padding: "2px 7px 1px"
  stamp-pass:
    backgroundColor: "transparent"
    textColor: "{colors.pass}"
    typography: "{typography.stamp}"
    rounded: "{rounded.hairline}"
    padding: "2px 7px 1px"
  input-field:
    backgroundColor: "{colors.field-paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.hairline}"
    padding: "0 10px"
    height: "38px"
  gate-fail:
    backgroundColor: "{colors.stamp}"
    textColor: "{colors.stamp-ink}"
    padding: "8px 10px 10px"
  attacker-button:
    backgroundColor: "{colors.carbon-red-fill}"
    textColor: "{colors.paper}"
    rounded: "{rounded.hairline}"
    padding: "0 18px"
    height: "40px"
---

# Design System: CardioChain

## Overview

**Creative North Star: "The Printout That Keeps Printing"**

The console is an ECG printout, not a dashboard. The ground is pale ECG paper, the type is warm thermal-print ink, and the salmon millimetre grid appears only under something that is actually plotted: the rhythm strip and the glucose trace. The strip is drawn in real units (25 mm/s, 10 mm/mV, 1 mm minor and 5 mm major squares, a 12 mm lead margin carrying the lead label "I" and a 1 mV calibration pulse). Each second is printed with a caliper bracket and its verdict underneath; drills land above the trace as rubber stamps.

Everything else is print layout. Regions are areas of the sheet marked by an ink rule above and a small-caps label. They are never boxes, cards or shadows. Density is high and tabular: measurement blocks, key/value print, thermal-print tables and a printer-tape log. Projector legibility sets the scale: the ventricular rate prints at 88px, the machine statement at 25px in narrow caps, and every gate verdict carries a word and a G/E code as well as a colour.

The colour is spent on verdicts. Red stamp means refused, green ink means accepted, amber means caution or simulation, and blue ballpoint marks anything a person can act on. The adversary window is the carbon copy: the same type, stamps and hairline rules struck in reverse on warm carbon, so it can never be mistaken for the gateway.

**Key Characteristics:**
- Paper ground, ink type, millimetre grid only under plotted data.
- Regions as printed areas: an ink rule above, small-caps label, no box.
- Archivo narrowed with the width axis for numerals and statements; JetBrains Mono for machine strings.
- Colour is reserved for verdict state and for the interactive pen layer.
- Rubber-stamp refusals: solid red blocks with mono E-codes.
- A carbon-copy dark variant reserved for the adversary.

## Colors

A warm paper-and-ink palette: four verdict and interaction inks over a salmon-tinted neutral ground.

### Primary
- **Refusal Stamp Red** (stamp): The only fill colour for refusal. It is used for solid E-code stamps, the failed gate cell, the alert strip, refused caliper labels and drill stamps on the strip, leads-off dashes, form errors, and the danger button's hover fill. Stamp text is always paper-coloured (stamp-ink).

### Secondary
- **Accepted Green Ink** (pass): Printed, never filled. It is used for PASS marks, the accepted machine statement, outlined pass stamps, the live-board pulse, the electrode contact bar, and the patient reassurance rule.
- **Ballpoint Blue** (pen): The interactive layer. It is used for links, crumbs, clickable row titles, focus outlines, text selection, checkbox accents, the caret, and the ring drawn around the selected packet on the strip. Pen Wash (pen-wash) is its hover tint on rows, drills and pen buttons.

### Tertiary
- **Caution Amber** (caution, with Caution Wash): The third verdict. It is used for warnings, a drill the gateway accepted, a frozen trace, the "hot" alert strip, and the simulation banner (wash ground, caution rule).

### Neutral
- **ECG Paper** (paper): The page ground and the canvas ground. It also serves as text on ink and stamp fills.
- **Shaded Paper** (paper-2): Button hover, the sign-in form panel, and the toast tape.
- **Field Paper** (field-paper): The ground inside inputs and selects only.
- **Minor Grid Salmon** (grid-minor) / **Major Grid Salmon** (grid-major): The millimetre grid inside canvases. Minor also serves as the electrode bar track, and major as the glucose band lines.
- **Thermal Ink** (ink): Text, region rules, table header rules, the primary button fill, and the trace itself.
- **Faded Ink** (ink-2): Secondary text, labels, captions, and inactive nav.
- **Pale Ink** (ink-3): Tertiary text, timestamps, input strokes, and counter numbers under brackets.
- **Hairline Salmon** (rule): Internal dividers between rows, gate cells and printhead columns, plus quiet stamps.

### Carbon copy (adversary window only)
- **Warm Carbon** (carbon) ground with **Carbon Raised** (carbon-2) for hover and selection. **Carbon Rule** / **Carbon Rule Strong** (carbon-rule, carbon-rule-2) for hairlines. **Carbon Text** (carbon-text) for type and section rules, with **Carbon Dim** / **Carbon Dim 2** (carbon-dim, carbon-dim-2) for secondary text.
- **Intercept Red** (carbon-red) for the wordmark, selected targets and rejected frames. **Carbon Stamp Fill** (carbon-red-fill) for stamps and the campaign button. **Signal Amber** (carbon-amber) for focus, harm notes and an accepted attack. **Carbon Green** (carbon-green) for the link LED and accepted frames.

### Named Rules
**The Verdict Spends the Colour Rule.** Red, green and amber mean refused, accepted and caution. They never decorate, and each one always travels with a word or a G/E code, never alone.

**The Grid Under Data Rule.** The salmon millimetre grid appears only where a signal is plotted, inside the canvas. It never appears as a page background or texture.

**The Ballpoint Rule.** Blue marks exactly what a person can act on or has selected: links, focus, selection, clickable row titles, pen buttons. Nothing static is blue.

**The Carbon Copy Rule.** The dark ground belongs to the adversary alone. The gateway console is always paper (color-scheme: light), and the attacker window is always carbon with red stamps.

## Typography

**Display Font:** Archivo variable (with 'Helvetica Neue', Arial, sans-serif), self-hosted, width axis 62–125%.
**Body Font:** Archivo variable.
**Label/Mono Font:** JetBrains Mono variable (with ui-monospace, 'SF Mono', Menlo, monospace).

**Character:** Archivo is a grotesque that narrows like chart-recorder lettering. Its width axis, not extra weight, makes the data numerals dense and tall. JetBrains Mono is the machine's own voice: it prints the hashes, nonces, counters and E-codes the gateway emits. All numerals are tabular throughout.

### Hierarchy
- **Display** (520, 88px, 0.86, width 72%): Only the live ventricular rate in the printhead, with the BPM unit at 22px. It drops to 64px at 720px and below.
- **Display Sheet** (640, 64px, 0.95, width 78%): The sign-in sheet title only. It drops to 48px, then 40px.
- **Headline** (650, 30px, 1.15, width 88%, balanced): The page title in each pagehead.
- **Statement** (700, 25px, 1.15, width 72%, uppercase): The machine statement line, for example "** PACKET 15 ACCEPTED · G1–G9 PASS **", coloured by verdict. Tally numerals sit nearby at 40px, 540, width 74%.
- **Gate Code** (650, 26px, width 78%): G1–G9 in the interval row. Lead readouts use the same narrow figure at 26px, 560.
- **Title** (600, 17px, 1.3): Row titles, statement banners and drill names (16px).
- **Body** (400, 16px, 1.5): Running text. Notes are 14.5px/1.55 in faded ink, capped at 75ch.
- **Label** (650, 12–13px, 0.08–0.09em, uppercase): Region headings, table headers, field labels and measurement keys ("VENT. RATE · MEDIAN R-R, 8 S").
- **Mono** (0.86em of context): Hex, keys, session ids, counters, hashes, log tape (12.5px/1.65) and the one-time code (20px, 700, 0.18em).
- **Stamp** (mono 700, 12px, 0.03em, uppercase): E-codes and verdict marks.

### Named Rules
**The Width Not Weight Rule.** Big numerals and statements get their presence by narrowing (font-stretch 72–88%), not by going heavier than 700.

**The Mono for Machine Rule.** JetBrains Mono prints only what the machine emits: hex, nonces, hashes, counters, ids, E-codes, stamps and the log tape. Human prose and labels stay in Archivo.

## Layout

The sheet is a single centred column, 1480px max, padded 20px 24px 64px (14px 16px 48px at 720px and below). Spacing follows the paper's millimetre: 4px is one mm on the strip, and the page rhythm runs at 10, 14, 24, 28 and 40px. Regions sit 28px apart, with 10px from their rule to their header and 12px under the header. Columns are 2-up, 1.35:1, or 3-up, with a 40px gap, and all of them collapse to one column at 1100px.

The live view stacks three bands at full width: the printhead (three columns at 1.05 : 1.25 : 1.15, a 2px ink rule above and a 1px rule below, hairline column dividers, stacking at 1000px), then the rhythm strip, then the G1–G9 interval row (nine equal cells, 3×3 at 900px). The strip shows 10 s of trace above 900px, 6 s above 560px and 4 s below that, so the millimetre stays honest at every width. The top bar is sticky at 56px. The red alert strip sticks under it and unfolds by grid-row. Toasts print as a single newest-only slip along the bottom edge.

The sign-in sheet is a 1.25 : 0.75 split: the print on the left, the form on a shaded-paper panel behind an ink rule. It stacks at 960px. The adversary window is a 340px target column plus a fluid column, 1440px max, stacking at 960px.

## Elevation & Depth

The system is completely flat and has no shadows. Depth comes from print weight. A 2px ink rule opens the printhead, a 1px ink rule opens every region and table header, and hairline salmon rules divide rows and cells within an area. Tonal shifts are limited to state: shaded paper on hover, pen wash on clickable rows, and the solid stamp fill on refusal. The only z-layering is functional: the sticky top bar, the sticky alert strip and the toast tape.

### Named Rules
**The Printed Area Rule.** A region is an ink rule, a small-caps label and content. It has no border box, no background card and no shadow, on either the paper or the carbon side.

## Shapes

Corners are hairline (2px) on buttons, inputs, selects and stamps. Everything else is square: the gate cells, the alert strip, the form error box and the segmented control. Circles appear only as status LEDs (9–10px). Inside the canvas, the strip's marks are drawn instruments: caliper brackets (a baseline with 4px upturned ends), dashed drop lines for drills, a dashed red baseline under leads-off spans, short R-peak ticks at the top of the trace, and an elliptical ballpoint ring around a selected packet. A short 10px ink tick marks the start of each gate cell. Icons are drawn inline SVG strokes (check, cross, the trace-mark logo), never glyphs.

## Components

### Buttons
Square-shouldered printed controls, quiet until pressed.
- **Shape:** Hairline corners (2px), 38px tall, or 30px for the small size.
- **Default:** Transparent, with a 1px ink stroke and ink text at 14.5px/600.
- **Primary:** Solid ink with paper text. Hover deepens the ink.
- **Danger:** A stamp-red stroke and text. Hover fills solid stamp red.
- **Pen:** A ballpoint stroke and text. Hover lays the pen wash.
- **Hover / Focus / Active:** Hover lays shaded paper. Focus-visible is a 2px pen outline offset 2px. Active nudges down 1px. Disabled sits at 45% opacity.
- **Link button:** Underlined pen text at 600, with no chrome.

### Stamps
The rubber-stamp verdict mark.
- **Style:** Mono 700 at 12px, uppercase, inside a 2px stroke with hairline corners. Solid stamps fill red with paper text. The outlined variants are pass (green), warn (amber) and quiet (rule).
- **Motion:** A new stamp lands: it scales from 1.35 and turns from -4° to rest in 0.22s on the house ease. On the canvas, drill stamps repeat the same landing.

### Cards / Containers
Containers are not cards. Regions, printhead columns, key/value print, rows and drills are all separated by rules (see Elevation & Depth). Internal padding runs 7–16px. Drill tiles form a grid of hairline-divided cells, at least 260px wide and 142px tall, that take the pen wash on hover.

### Inputs / Fields
- **Style:** 38px tall, field-paper ground, a 1px pale-ink stroke, hairline corners and the pen caret. The field label is the small-caps label above it.
- **Hover / Focus:** Hover darkens the stroke to ink. Focus draws a 2px pen outline and a pen border.
- **Error:** A 2px stamp-red bordered block of red text. Success is a 1px green-bordered block.

### Navigation
The top bar is a printed header: wordmark and trace mark, then a vertical hairline, then text tabs at 14.5px/550 in faded ink. The active tab turns ink, with a 3px ink underline that sits on the bar's bottom rule. At 720px and below the tabs wrap to a full-width scrolling row under a hairline. Sign-in tabs and the segmented control use the same ink underline or ink fill.

### Rhythm Strip (signature)
A canvas on paper that draws its own minor and major grid, the lead label "I", and the 1 mV × 200 ms calibration pulse in a 12 mm left margin. The trace is ink at 1.7px, or amber when frozen. A caliper bracket per second carries its counter and a green PASS, or a solid red E-code block on refusal. Drills drop a dashed line and land a stamp in the top band. Clicking a bracket selects the packet: a pen wash fills that second and a ballpoint ring circles its label. Below the canvas, a 12.5px caption gives the units, filter and source.

### G1–G9 Interval Row (signature)
Nine cells, each with a narrow gate code, a label, and a verdict pinned to the bottom (a green check and PASS, or a muted skip at half opacity). A gate that refuses becomes a solid stamp-red cell with paper type. A drill that hit a gate shows its E-code stamp inside the cell.

### Status Bands
The simulation banner is a full-width caution-wash strip. The alert strip is a solid stamp-red band (amber when hot) carrying a narrow uppercase 18px lead. The toast is one shaded-paper slip with an ink top rule, and its lead word is coloured by verdict.

## Do's and Don'ts

### Do:
- **Do** draw any new plot on paper (#FFF4F0) with the 1 mm / 5 mm salmon grid in real units, with a lead label and calibration mark where the signal is cardiac.
- **Do** open every new region with a 1px ink rule and a 12–13px uppercase label at 0.08–0.09em tracking.
- **Do** pair every verdict colour with a word or code: PASS, a G-number, an E-code, or LEADS OFF.
- **Do** narrow Archivo (font-stretch 72–88%) for any numeral meant to be read across the room.
- **Do** print refusals as solid stamp-red blocks with mono paper-coloured text and 2px corners.
- **Do** use the house ease cubic-bezier(.16, 1, .3, 1) and keep transitions at 0.15–0.3s. Honour prefers-reduced-motion by removing all animation.

### Don't:
- **Don't** box a region in a bordered card or float it on a tinted panel, and don't add a box-shadow anywhere. The sign-in form's full-height shaded half-sheet is the only tinted area.
- **Don't** lay the millimetre grid behind text, tables or empty space.
- **Don't** use blue for anything a person cannot click, focus or select.
- **Don't** set human prose or labels in JetBrains Mono.
- **Don't** put the gateway console on a dark ground; carbon belongs to the adversary window only.
- **Don't** round corners beyond 2px, except for circular status LEDs and the scrollbar thumb.
