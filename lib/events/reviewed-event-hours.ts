// Local hours on nights with a listed event only. These estimates are for
// Open now. They are not a weekly schedule or evidence of an announced time.
type EventNight = { _id?: string; venueId?: string; date: string };
type Hours = { openingHour?: number; nextDayClosingHour: number };

export function reviewedEventHours(event: EventNight, outing: string): Hours | undefined {
  switch (event.venueId) {
    case "k17bp4t9435fgrfxkbpjb7ax3h897rjd": { // Vinyl, Braće Krsmanović 8
      // The local programme text for this Merak specifies 22–03.
      // https://provedi.se/sr/activities/bg/vinyl-33-1-3-29-decembar-merak-u5wgsgbzg69yax6sn9ftjr
      const merak = event._id === "j571yxqmv696a9x2ys9j8yq6j18kntah" && event.date === "2026-12-29";
      return { openingHour: 22, nextDayClosingHour: merak ? 3 : 4 };
    }
    case "k17fw12g0wc3s3yg5bk4vrnn0s897kst": { // Jewish Cultural Center, Jevrejska 16
      const weekday = new Date(outing + "T12:00:00Z").getUTCDay();
      return { nextDayClosingHour: weekday === 0 || weekday >= 5 ? 1 : 0 };
    }
    case "k171tp54a7bcdnjmchb42cjca9897h0r": // Kvaka 22, Ruzveltova 39
      return { nextDayClosingHour: 1 };
  }
}
