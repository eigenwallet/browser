const ADJECTIVES = [
  "Amber", "Brisk", "Cedar", "Copper", "Coral", "Dusky", "Ember", "Frost",
  "Golden", "Granite", "Hazel", "Indigo", "Ivory", "Jade", "Lunar", "Maple",
  "Misty", "Olive", "Quiet", "Rapid", "Rusty", "Sable", "Silver", "Solar",
  "Stormy", "Swift", "Teal", "Tidal", "Velvet", "Wild", "Winter", "Zesty",
];
const ANIMALS = [
  "Badger", "Bison", "Crane", "Falcon", "Ferret", "Finch", "Fox", "Gecko",
  "Heron", "Ibis", "Jackal", "Koala", "Lynx", "Marten", "Moose", "Newt",
  "Otter", "Owl", "Panda", "Puffin", "Quail", "Raven", "Robin", "Salmon",
  "Seal", "Sparrow", "Stoat", "Swan", "Tapir", "Walrus", "Wolf", "Wren",
];

export function walletName(id: string): string {
  if (!/^[0-9a-f]{8}/.test(id)) {
    throw new Error(`The wallet id ${id} does not start with 8 hex characters`);
  }
  const bits = Number.parseInt(id.slice(0, 8), 16);
  return `${ADJECTIVES[bits % ADJECTIVES.length]} ${ANIMALS[Math.floor(bits / ADJECTIVES.length) % ANIMALS.length]}`;
}
