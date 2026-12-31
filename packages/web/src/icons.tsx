// Feature entry icons shared by the header, the feature pages and Settings (REQ-0027 review: no page imports another page for an icon).
export function FactoryIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M3 21V11l5 3v-3l5 3v-3l5 3V4h3v17zM3 21h18M7 18h2M12 18h2M17 18h1"/>
  </svg>;
}

/** Settings (REQ-0030): a screwdriver crossed under a wrench. */
export function SettingsIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-8 8l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 8-8z"/>
    <path d="M8.6 8.6 5.4 5.4 3.2 4.6 2.4 3.2l.8-.8 1.4.8.8 2.2M15.2 16.4l1.2-1.2 4.8 4.4a1.6 1.6 0 0 1-2.2 2.2z"/>
  </svg>;
}

/** Doctor (REQ-0028): a stethoscope. */
export function StethoscopeIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M6 3H5v6a4 4 0 0 0 8 0V3h-1M9 13v2a5 5 0 0 0 10 0v-2"/><circle cx="19" cy="11" r="2"/>
  </svg>;
}

export function DoorIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M4 21h16M6 21V4.5a1 1 0 0 1 .8-1l8.4-1.4a1 1 0 0 1 1.2 1V21M16.4 4H18a1 1 0 0 1 1 1v16"/><circle cx="13.3" cy="12" r=".9" fill="currentColor" stroke="none"/>
  </svg>;
}
