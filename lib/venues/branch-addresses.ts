// Only complete street addresses separated by a middle dot represent distinct branches.
export function getVenueBranches(location?: string | null) {
  if (!location?.includes(" · ")) return [];
  const addresses = [...new Set(location.split(" · ").map(part => part.trim()))];
  if (addresses.length < 2 || !addresses.every(address =>
    /^\p{L}[^,]*\s\d{1,4}\p{L}?,\s*(?:Beograd|Belgrade|Београд)$/iu.test(address)
  )) return [];

  return addresses.map(address => ({
    address,
    href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`,
  }));
}
