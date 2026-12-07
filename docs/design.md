# Design System and UI Guidelines

## 1. Design Direction

GCETTB Centenary TechFest follows a premium institutional visual identity combining:

- Royal blue technology-inspired elements.
- Brass and gold centenary accents.
- Clean academic presentation.
- Modern responsive layouts.
- Technical typography and structured information.
- Light and dark theme support.

The visual language should communicate institutional heritage, engineering, innovation and the 1927–2027 centenary celebration.

## 2. Color System

The design uses CSS custom properties defined in:

`partner-ui/gcettb1/style.css`

### Light Theme

| Token | Value | Purpose |
|---|---|---|
| bg-canvas | #f8f7f3 | Main page background |
| bg-surface | #ffffff | Cards and surfaces |
| bg-subtle | #f0eee8 | Secondary surfaces |
| text-primary | #0d2044 | Primary text |
| text-secondary | #3b4b63 | Secondary text |
| text-muted | #64748b | Muted text |
| accent-tech | #13346e | Technology blue |
| accent-brass | #9b7320 | Gold/brass accent |
| accent-urgent | #b91c1c | Urgent status |
| border-hairline | #e2dfd6 | Subtle borders |
| border-strong | #c6c0b2 | Strong borders |

### Dark Theme

| Token | Value | Purpose |
|---|---|---|
| bg-canvas | #081224 | Main page background |
| bg-surface | #0f1d38 | Cards and surfaces |
| bg-subtle | #152647 | Secondary surfaces |
| text-primary | #f5f2ea | Primary text |
| text-secondary | #b7c6de | Secondary text |
| text-muted | #7f95b8 | Muted text |
| accent-tech | #7db0f7 | Technology blue |
| accent-brass | #e0bc5b | Gold/brass accent |
| accent-urgent | #f87171 | Urgent status |

### Institutional Accent

The dark institutional band uses a royal-blue gradient:

`linear-gradient(135deg, #0c1f42 0%, #153469 100%)`

Brass accents use `#e0bc5b` in the dark theme.

## 3. Typography

The primary body font is:

`Plus Jakarta Sans`

The fallback stack is:

`-apple-system, BlinkMacSystemFont, sans-serif`

The interface also uses technical monospace-style utility classes for:

- Metadata.
- Section labels.
- Dates and timestamps.
- Administrative information.
- Technical status indicators.

Typography should maintain clear hierarchy and readable contrast.

## 4. Theme System

The application supports:

- Light theme.
- Dark theme.
- A theme toggle in the navigation interface.
- CSS custom properties for theme-dependent colors.

Theme attributes are applied through the root HTML element:

`data-theme="light"`

`data-theme="dark"`

New components should use existing CSS variables instead of hardcoding theme-specific colors.

## 5. Layout and Responsive Design

The interface uses responsive layouts and utility classes.

Design requirements:

- Desktop navigation must remain clear and structured.
- Mobile navigation must remain accessible.
- Content cards should adapt to smaller screens.
- Administrative forms must remain usable on mobile.
- Media previews must preserve appropriate aspect ratios.
- Modals must remain within the viewport.
- Important actions must remain easy to identify.

Existing responsive breakpoints are defined in `style.css`, including mobile and tablet layouts.

## 6. Component Guidelines

### Navigation
- Institutional branding and centenary identity.
- Responsive desktop and mobile navigation.
- Clear public navigation links.
- Dedicated Maintainer Console access.

### Buttons
- Consistent visual hierarchy.
- Royal-blue and brass accent treatments.
- Clear hover and focus states.
- Distinct urgent or destructive actions.

### Cards
- Consistent spacing and borders.
- Clear titles and metadata.
- Responsive media previews.
- Readable text contrast.

### Notices and Events
- Clearly distinguish dates, categories and status.
- Make important announcements easy to locate.
- Keep event information structured.

### Gallery and Videos
- Use appropriate media aspect ratios.
- Avoid unnecessary media loading.
- Provide accessible controls and previews.
- Keep captions and metadata readable.

### Administrative Interface
- Maintain a structured publishing workflow.
- Separate content-management sections.
- Provide clear validation and error feedback.
- Make permission-sensitive actions understandable.

### Modals and Notifications
- Preserve viewport boundaries.
- Maintain readable content hierarchy.
- Provide clear close and confirmation controls.
- Use consistent notification styling.

## 7. Motion and Accessibility

The interface includes motion and reveal effects.

Respect reduced-motion preferences:

`prefers-reduced-motion: reduce`

Design requirements:

- Avoid motion that interferes with reading.
- Preserve keyboard accessibility.
- Maintain sufficient color contrast.
- Use meaningful labels for interactive controls.
- Ensure forms provide understandable validation feedback.
- Keep focus states visible.
- Support readable layouts on narrow screens.

## 8. Icons and Visual Assets

The application references Lucide icons through its existing frontend integration.

Bundled visual assets include:

- GCETTB institutional logo.
- Hero video assets.
- Partner logo assets.
- QR-code library.

Do not replace official institutional branding without approval.

## 9. Design Consistency Rules

- Reuse existing CSS variables.
- Avoid introducing unrelated color palettes.
- Preserve the royal-blue and brass identity.
- Maintain consistent spacing and typography.
- Keep desktop and mobile experiences aligned.
- Do not introduce unnecessary animation.
- Test both themes after visual changes.
- Verify modals, forms, cards and navigation after CSS modifications.

## 10. Design File References

Main styling:

`partner-ui/gcettb1/style.css`

Main interface:

`partner-ui/gcettb1/index.html`

Theme configuration and component styling should be maintained in these active application files.
