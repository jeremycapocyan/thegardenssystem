# The Gardens interface

Modern operations workspace for court finance, people, and customer requests.

## Direction

Use a calm, precise app shell. Keep the owner's original crest and wordmark,
navy, burgundy, and cream. Use Inter Variable for the web interface, with
tabular numerals for money. Existing embedded serif report fonts remain suitable
for printed documents. Inter is self-hosted under the SIL Open Font License.

UI/UX Pro Max guidance consulted: App Shell / Data-Dense Dashboard and Minimal
Swiss (Inter / Inter). Adapt its recommendations to the existing brand.
The chart search did not produce a suitable result after its narrower retry;
use standard grouped bars, a payout trend line, and an accessible data table.

## Tokens

- Canvas: #f5f6f8; surface: #ffffff; text: #17283d; muted: #5d697a.
- Navy: #001b3d; burgundy: #8e3030; cream: #fffadc; green: #32664b.
- Border: #e0e5ec; control border: #8793a5; focus: #8e3030.
- 4px spacing base; 16 / 24 / 32px section rhythm.
- 12px controls, 16px cards, 20px dialogs. Subtle shadows, no decorative blur.
- Body 15–16px; secondary text at least 12px; mobile inputs 16px.

## Behavior

Group navigation by Money, Planning, and Management. Give the payout basis a
clear visual priority. Keep reconciliations available through an explicit
disclosure. Never change financial calculations for presentation.

Use 140ms control feedback and 280ms entrance transitions on opacity/transform.
Honor prefers-reduced-motion. No animated money counters or ongoing decorative
motion. Tables scroll inside their own container. No page-wide overflow.

Keep visible keyboard focus, 44px controls, labeled fields, accessible chart
values, disabled/loading states, mobile drawer Escape and focus handling.
Use Lucide icons consistently. Preserve role-based navigation and all existing
account and finance permissions.
