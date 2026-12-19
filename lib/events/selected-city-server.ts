import "server-only";
import { cookies } from "next/headers";
import { CITY_COOKIE, preferredCity, type CityFilter } from "./event-city";

export async function getSelectedCity(value?: string | string[]): Promise<CityFilter> {
  const stored = (await cookies()).get(CITY_COOKIE)?.value;
  return preferredCity(Array.isArray(value) ? value[0] : value, stored);
}
