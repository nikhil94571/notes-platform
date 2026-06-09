/* ============================================================
   ICONS — single inline-SVG component used across the UI.
   ============================================================ */
import React from "react";

export function Icon({ name, className }) {
  const p = {
    search:  <><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></>,
    chevron: <path d="m9 6 6 6-6 6"/>,
    book:    <><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H19v15H6a2 2 0 0 0-2 2z"/><path d="M19 19a2 2 0 0 1-2 2H6"/></>,
    chat:    <path d="M4 5h16v11H9l-4 3v-3H4z"/>,
    layers:  <><path d="m12 3 8 4.5-8 4.5-8-4.5z"/><path d="m4 12 8 4.5 8-4.5"/><path d="m4 16.5 8 4.5 8-4.5"/></>,
    edit:    <><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m14 6 4 4"/></>,
    send:    <path d="M5 12 19 5l-4 14-3.5-5.5L18 7"/>,
    close:   <><path d="m6 6 12 12"/><path d="m18 6-12 12"/></>,
    check:   <path d="m5 12 4.5 4.5L19 7"/>,
    menu:    <><path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/></>,
    quote:   <><path d="M9 7H5v6h4l-1.5 4M19 7h-4v6h4l-1.5 4"/></>,
    up:      <path d="m6 14 6-6 6 6"/>,
    down:    <path d="m6 10 6 6 6-6"/>,
    pin:     <><path d="M12 21s7-5.5 7-11a7 7 0 1 0-14 0c0 5.5 7 11 7 11Z"/><circle cx="12" cy="10" r="2.5"/></>,
    sidebar: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></>,
    panelClose: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="m15 9-2 3 2 3"/></>,
    eye:     <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="2.5"/></>,
    upload:  <><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></>,
    plus:    <><path d="M12 5v14"/><path d="M5 12h14"/></>,
    folder:  <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></>,
    section: <><path d="M5 7h14"/><path d="M5 12h14"/><path d="M5 17h9"/></>,
    file:    <><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/></>,
    type:    <><path d="M4 7V5h16v2"/><path d="M12 5v14"/><path d="M9 19h6"/></>,
    arrowDown: <path d="M12 5v14m0 0 5-5m-5 5-5-5"/>,
    grip:    <><circle cx="9" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="18" r="1"/></>,
    shield:  <><path d="M12 3 5 6v5c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z"/><path d="m9 12 2 2 4-4"/></>,
    alert:   <><path d="M12 4 3 19h18z"/><path d="M12 10v4"/><path d="M12 17h.01"/></>,
  }[name];
  return (
    <svg className={"ico " + (className || "")} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {p}
    </svg>
  );
}
