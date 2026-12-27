/**
 * How a chat with Genie begins, on the home page and in an empty chat: Genie speaks first, and a few
 * answers are ready to press. The pictures are single drawings from the background (doodle.svg).
 */
import type { ReactNode } from "react";

export type Idea = readonly [doodle: string, text: string];

export const Doodle = ({ name }: { name: string }) => (
  <svg className="doodle" viewBox="0 0 48 48" aria-hidden>
    <use href={`/doodle.svg#${name}`} />
  </svg>
);

/** Which cities have an open restaurant of a cuisine. A test compares this with the dataset. */
export const SOLD_IN = {
  "South Indian": ["Bengaluru", "Mumbai", "Hyderabad", "Chennai", "Pune"],
  "North Indian": ["Bengaluru", "Delhi", "Pune"],
  "Street Food": ["Bengaluru", "Mumbai", "Delhi", "Pune"],
  Chinese: ["Bengaluru", "Mumbai", "Delhi", "Chennai", "Pune"],
  Biryani: ["Mumbai", "Hyderabad", "Chennai"],
  Healthy: ["Mumbai", "Delhi", "Hyderabad", "Chennai"],
  Desserts: ["Bengaluru", "Delhi", "Pune"],
} as const;

/** Best first. Without a cuisine, every city has something that fits. */
type Wish = readonly [doodle: string, text: string, cuisine?: keyof typeof SOLD_IN];
const BREAKFAST: readonly Wish[] = [
  ["dosa", "Dosa for breakfast", "South Indian"],
  ["idli", "Idli that arrives fast", "South Indian"],
  ["cutlery", "Aloo paratha for breakfast", "North Indian"],
  ["leaf", "Something healthy under ₹300", "Healthy"],
  ["chai", "Something light that arrives fast"],
  ["jalebi", "Something sweet under ₹200", "Desserts"],
];
const LUNCH: readonly Wish[] = [
  ["biryani", "Biryani for two", "Biryani"],
  ["leaf", "Healthy food under ₹300", "Healthy"],
  ["cutlery", "Dal makhani for lunch", "North Indian"],
  ["chilli", "Something spicy under ₹300"],
  ["dosa", "Masala dosa for lunch", "South Indian"],
  ["noodles", "Noodles under ₹300", "Chinese"],
];
const SNACKS: readonly Wish[] = [
  ["burger", "Vada pav that arrives fast", "Street Food"],
  ["ladoo", "Pani puri for the office", "Street Food"],
  ["donut", "Something sweet under ₹200", "Desserts"],
  ["leaf", "Something healthy under ₹300", "Healthy"],
  ["idli", "Medu vada that arrives fast", "South Indian"],
  ["chilli", "Something spicy under ₹300"],
  ["biryani", "Biryani that arrives fast", "Biryani"],
];
const DINNER: readonly Wish[] = [
  ["biryani", "Biryani for two", "Biryani"],
  ["noodles", "Noodles under ₹300", "Chinese"],
  ["idli", "A light dinner that arrives fast"],
  ["cone", "A dessert for tonight", "Desserts"],
  ["dosa", "Masala dosa for dinner", "South Indian"],
  ["leaf", "Healthy food under ₹300", "Healthy"],
];

/**
 * Four ideas for this hour that this city can deliver.
 * Why by city: "Biryani for two" was the first button in Bengaluru, where no restaurant has any.
 */
export function ideasAt(hour: number, city: string): readonly Idea[] {
  const wishes =
    hour >= 5 && hour < 11 ? BREAKFAST : hour >= 11 && hour < 16 ? LUNCH : hour >= 16 && hour < 19 ? SNACKS : DINNER;
  return wishes
    .filter(([, , cuisine]) => !cuisine || (SOLD_IN[cuisine] as readonly string[]).includes(city))
    .slice(0, 4)
    .map(([doodle, text]) => [doodle, text]);
}

export const greetingAt = (hour: number) =>
  hour >= 5 && hour < 12 ? "Good morning" : hour >= 12 && hour < 17 ? "Good afternoon" : "Good evening";

/** Genie's first words, as a message like all the others. */
export const FirstWords = ({ children }: { children: ReactNode }) => (
  <div className="first-words">
    <img src="/map/lamp.svg" alt="" />
    <p className="text">{children}</p>
  </div>
);

export const Ideas = ({
  ideas,
  busy,
  onChoose,
}: {
  ideas: readonly Idea[];
  busy?: boolean;
  onChoose: (text: string) => void;
}) => (
  <div className="ideas">
    {ideas.map(([doodle, text]) => (
      <button key={text} type="button" disabled={busy} onClick={() => onChoose(text)}>
        <Doodle name={doodle} />
        <span>{text}</span>
      </button>
    ))}
  </div>
);

export const Arrow = () => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden>
    <path d="M12 19.5v-15M5.5 11 12 4.5l6.5 6.5" />
  </svg>
);
