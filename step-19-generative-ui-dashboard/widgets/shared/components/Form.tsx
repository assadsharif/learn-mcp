// Form: a titled form, its labelled fields, its problems and its buttons.
// Use it when the user gives information. It checks nothing itself: the
// server checks everything again, because showing a form is not a permission.
import type { ReactNode } from "react";
import "./components.css";

/** `onSubmit` is left out for a screen with buttons only, such as a review. */
export function Form({ title, onSubmit, children }: { title: string; onSubmit?: () => void; children: ReactNode }) {
  const inside = (
    <>
      <h2>{title}</h2>
      {children}
    </>
  );
  if (!onSubmit) return <div className="form">{inside}</div>;
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {inside}
    </form>
  );
}

export function Field({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={wide ? "wide" : undefined}>
      {label}
      {children}
    </label>
  );
}

export function Problems({ list }: { list: string[] }) {
  if (list.length === 0) return null;
  return (
    <ul className="sr-error" role="alert">
      {list.map((p) => (
        <li key={p}>{p}</li>
      ))}
    </ul>
  );
}

export function Actions({ children }: { children: ReactNode }) {
  return <div className="actions">{children}</div>;
}
