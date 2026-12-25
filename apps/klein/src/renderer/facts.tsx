import { Fragment } from "react";

/** Facts joined with " · ", each dot in a span of its own: the look leaves space instead. */
export function Facts({ text }: { text: string }) {
  return <>{text.split(" · ").map((fact, index) => <Fragment key={index}>{index > 0 && <span className="fact-dot"> · </span>}{fact}</Fragment>)}</>;
}
