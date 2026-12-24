// Badge: a status as a dot AND a word, so it never depends on colour alone.
import type { Tone } from "../format.ts";
import "./components.css";

export const Badge = ({ text, tone }: { text: string; tone: Tone }) => <span className={`badge ${tone}`}>{text}</span>;
