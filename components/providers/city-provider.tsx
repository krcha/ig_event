"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { CITY_COOKIE, preferredCity, type CityFilter } from "@/lib/events/event-city";

const CityContext = createContext<{ city: CityFilter; save: (city: CityFilter) => void }>({
  city: "belgrade", save: () => {},
});

export function CityProvider({ initialCity, children }: { initialCity: CityFilter; children: ReactNode }) {
  const [city, setCity] = useState(initialCity);
  const value = useMemo(() => ({
    city,
    save(next: CityFilter) {
      setCity(next);
      try {
        document.cookie = CITY_COOKIE + "=" + next + "; Path=/; Max-Age=31536000; SameSite=Lax" +
          (window.location.protocol === "https:" ? "; Secure" : "");
      } catch {
        // The URL and in-memory preference still work with cookies disabled.
      }
    },
  }), [city]);
  return <CityContext.Provider value={value}>{children}</CityContext.Provider>;
}

export function useCityPreference() {
  return useContext(CityContext);
}

export function useSelectedCity(): CityFilter {
  const { city } = useCityPreference();
  const search = useSearchParams();
  return preferredCity(search.get("city"), city);
}
