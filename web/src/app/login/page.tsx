/** Logging in and signing up (M1). */
import { LoginPage } from "@/ui/welcome";

export const metadata = { title: "Log in · Twiggy Genie" };

/** `/login?new` opens the sign-up at once, for the button on the home page. */
export default async function Login({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <LoginPage startNew={"new" in (await searchParams)} />;
}
