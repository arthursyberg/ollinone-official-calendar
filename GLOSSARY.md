# Calendar

A warm, shared household calendar for OllinOne Hubs, spanning the desktop web app and the mobile **Sister App**.

## Language

**Sister App**:
The native mobile client for **Calendar** targeting iOS and Android, connected to a household's OllinOne Hub via **Pairing**.
_Avoid_: Companion app, mobile web, wrapper

**Pairing**:
Connecting a **Sister App** to a household's OllinOne Hub by scanning the Hub's `ollinone://pair` QR code (or entering the Hub address) and signing in through the system browser sheet.
_Avoid_: Mobile login, device registration, linking

**Cover**:
The deep cobalt (`#141A45` light / `#10153A` dark) structural surface used for the pairing screen and the calendar drawer/sidebar, carrying light-on-cobalt ink and **Marker** highlights.
_Avoid_: Dark sidebar, navy panel, theme header

**Studio Paper**:
The cool paper-and-slate surface system (`#EEF0F3` / `#0D1015` background, `#FFFFFF` / `#151A21` elevated surfaces) with tight `3–10pt` corners and **Hairline** rules.
_Avoid_: Card UI, pill design, material default

**Marker**:
The `#FFE14D` highlighter yellow (paired with `#141A24` ink) reserved strictly for **Today** and the **New Event** action.
_Avoid_: Accent yellow, warning yellow, badge color

**Hairline**:
A crisp `1px`/`1pt` divider (`#E3E6EB` light / `#232A34` dark) separating grid cells, panels, and list rows without drop shadows or soft cards.
_Avoid_: Border, separator line, shadow divider

**Event Tint**:
An opaque surface-mixed fill derived from a calendar's color (`15%` light / `24%` dark into the surface) paired with a `3pt` solid left edge so gridlines never bleed through.
_Avoid_: Transparent event, alpha fill, pill chip
