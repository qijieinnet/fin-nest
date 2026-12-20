import type { ReactNode } from "react";

export type DetailRow = {
  className?: string;
  label: string;
  value: ReactNode;
};

export function ReadonlyRow({ className, label, value }: DetailRow) {
  return (
    <div className={["bill-detail__readonly-row", className].filter(Boolean).join(" ")}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export function ReadonlyCard({ children }: { children: ReactNode }) {
  return <div className="transaction-form__card bill-detail__readonly-card">{children}</div>;
}
