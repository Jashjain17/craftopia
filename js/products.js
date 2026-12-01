// Craftopia catalogue.
//
// To add a product, copy one of the objects below and change the values.
// Browse is ordered by "Featured / Best Selling" (salesCount, then a seeded
// category-interleaved shuffle); `addedAt` is still used by the Newest sort.
//
// Fields:
//   id        unique, kebab-case
//   name      shown on the card
//   price     number, in rupees
//   category  must match a label in the All Products category menu exactly
//   addedAt   YYYY-MM-DD; newer dates sort first in the Newest sort
//   soldOut   true shows the "Sold out" badge (stock 0 also shows it)
//   salesCount  paid units sold; drives the Featured / Best Selling sort.
//               Defaults to 0. Paid orders increment it automatically.
//   stock     units available; decremented atomically when an order is created.
//             A missing stock field is treated as 0 (sold out), never as
//             unlimited stock. Ignored when madeToOrder is true.
//   madeToOrder  true = no stock count: never sold out, never stock-decremented
//                and never blocked by the 15-minute reservation hold.
//   category / subCategory / subSlug  Magazines use category "Magazines" and a
//                sub-category for the ?category=magazines&sub=<slug> routes.
//   description  optional long copy shown on the product page.
//   image        optional cover photo path, e.g. assets/magazines/... (relative URL).
//   images       optional gallery image paths; the first image is the card cover.
//   art       which line icon to draw (thali, hanging, card, magazine, nameplate,
//             frame, keychain, sipper, wick, jar, box, mold, pigment, flakes, cups, art)
//   palette   4 colours for the card's resin-pour background
//
// --- Magazines -------------------------------------------------------------
// Each folder under Website/ is ONE made-to-order product. The page images are
// copied to assets/magazines/<slug>/edition-<n>.jpg so the paths are URL-safe
// and the bytes match the .jpg extension (the originals are JPEG files named
// .PNG). The first image is the card cover; every image is a gallery sample.
function magazineImages(slug, count) {
  return Array.from(
    { length: count },
    (_, index) => `assets/magazines/${slug}/edition-${index + 1}.jpg`
  );
}

export const MAGAZINE_GROUPS = [
  {
    slug: "mothers-day",
    label: "Mother's Day Magazine",
    price: 449,
    images: magazineImages("mothers-day", 8),
    palette: ["#f7e8e2", "#e7c3bb", "#b97b6d", "#fdf4f0"],
    description:
      "A heartfelt, lyrical way to say 'Happy Mother's Day.' Fully personalised and aesthetically designed with your photos, messages, and cherished memories. Printed in A4 size with 4 pages (8 sides) — because flowers fade and chocolates finish, but this keepsake magazine lasts forever. How to customise: After placing your order, share 54–60 photos with us on WhatsApp at 8474074978 and we will help bring your edition to life.",
  },
  {
    slug: "anniversary",
    label: "Anniversary Magazine",
    price: 669,
    images: magazineImages("anniversary", 16),
    palette: ["#f3e6e7", "#d9aeb4", "#8f5a63", "#fbf3f4"],
    description:
      "A thoughtful, romantic way to say 'Happy Anniversary' to your special person. Fully personalised and aesthetically crafted with your favourite photos, notes, and milestones. Printed in A4 size with 8 pages (16 sides) — because flowers fade and chocolates finish, but this keepsake magazine lasts forever. How to customise: After placing your order, share 54–60 photos, your anniversary date, and the couple's names on WhatsApp at 8474074978.",
  },
  {
    slug: "birthday",
    label: "Birthday Magazine",
    price: 449,
    images: magazineImages("birthday", 8),
    palette: ["#f6ead9", "#e8c9a1", "#c08a4b", "#fdf7ee"],
    description:
      "A creative, memorable way to say 'Happy Birthday' to someone special. Fully personalised and aesthetically styled with your photos, wishes, and favourite moments. Printed in A4 size with 4 pages (8 sides) — because flowers fade and chocolates finish, but this keepsake magazine lasts forever. How to customise: After placing your order, share 32–40 photos along with the birthdate, name, and custom text on WhatsApp at 8474074978.",
  },
  {
    slug: "valentines-love",
    label: "Valentine's Love Magazine",
    price: 559,
    images: magazineImages("valentines-love", 12),
    palette: ["#f9e4e7", "#eab6c1", "#b94a63", "#fdf3f5"],
    description:
      "A romantic, aesthetic way to tell someone 'You're my person.' Fully personalised with your favourite memories, love notes, and photos. Printed in A4 size with 6 pages (12 sides) — because flowers fade and chocolates finish, but this keepsake magazine lasts forever. Prepaid orders only. How to customise: After placing your order, share 47–55 photos, couple names, anniversary/special date, and custom text on WhatsApp at 8474074978.",
  },
];

const MAGAZINE_PRODUCTS = MAGAZINE_GROUPS.map((group) => ({
  id: `${group.slug}-magazine`,
  name: group.label,
  price: group.price,
  category: "Magazines",
  subCategory: group.label,
  subSlug: group.slug,
  addedAt: "2026-11-30",
  soldOut: false,
  salesCount: 0,
  madeToOrder: true,
  description: group.description,
  image: group.images[0],
  images: group.images,
  art: "magazine",
  palette: group.palette,
}));

export const PRODUCTS = [
  // --- sample pieces for the current category menu (replace with real listings) ---
  {
    id: "tilak-thali-ivory-gold",
    name: "Resin tilak thali — ivory & gold",
    price: 899,
    category: "Tilak thali",
    addedAt: "2026-10-26",
    soldOut: false,
    salesCount: 0,
    stock: 8,
    art: "thali",
    palette: ["#f3e9d5", "#e7d4ae", "#c9a35e", "#fbf7ee"],
  },
  {
    id: "shubh-labh-hanging-pair",
    name: "Shubh labh hanging pair",
    price: 649,
    category: "Shubh labh",
    addedAt: "2026-10-26",
    soldOut: false,
    salesCount: 0,
    stock: 12,
    art: "hanging",
    palette: ["#f1e2d6", "#dfae8e", "#b0624b", "#f9f0e9"],
  },
  {
    id: "personalised-wallet-card",
    name: "Personalised resin wallet card",
    price: 399,
    category: "Wallet card",
    addedAt: "2026-10-26",
    soldOut: false,
    salesCount: 0,
    stock: 20,
    art: "card",
    palette: ["#f8eae6", "#eccbc4", "#c98b86", "#fdf5f2"],
  },
  {
    id: "pressed-flower-hanging",
    name: "Pressed flower wall hanging",
    price: 1299,
    category: "Hanging",
    addedAt: "2026-10-25",
    soldOut: false,
    salesCount: 0,
    stock: 6,
    art: "hanging",
    palette: ["#ebf0e5", "#cedbc2", "#8fa586", "#f7faf3"],
  },
  {
    id: "resin-magazine-holder",
    name: "Resin magazine holder",
    price: 1499,
    category: "Magazine Holder",
    addedAt: "2026-10-25",
    soldOut: false,
    salesCount: 0,
    stock: 4,
    art: "magazine",
    palette: ["#efe5d7", "#d6bd9f", "#9c7a56", "#f9f2e9"],
  },
  {
    id: "personalised-nameplate",
    name: "Personalised resin nameplate",
    price: 1899,
    category: "Nameplate",
    addedAt: "2026-10-25",
    soldOut: false,
    salesCount: 0,
    stock: 5,
    art: "nameplate",
    palette: ["#e6eaf1", "#aebbd2", "#5f7298", "#f4f7fb"],
  },
  {
    id: "religious-frame-om",
    name: "Resin religious frame — Om",
    price: 1199,
    category: "Religious frames",
    addedAt: "2026-10-25",
    soldOut: false,
    salesCount: 0,
    stock: 7,
    art: "frame",
    palette: ["#f9edda", "#f1d0a0", "#d89b4e", "#fdf7ec"],
  },
  {
    id: "ocean-keychain",
    name: "Resin keychain — ocean",
    price: 249,
    category: "Keychain",
    addedAt: "2026-10-25",
    soldOut: false,
    salesCount: 0,
    stock: 25,
    art: "keychain",
    palette: ["#e3eef4", "#b7d3e0", "#6f9cb5", "#f3f9fc"],
  },
  {
    id: "personalised-glass-sipper",
    name: "Personalised glass sipper",
    price: 749,
    category: "Glass sipper",
    addedAt: "2026-10-25",
    soldOut: false,
    salesCount: 0,
    stock: 15,
    art: "sipper",
    palette: ["#e5f0ed", "#bedbd4", "#7aa9a0", "#f4f9f7"],
  },

  {
    id: "ocean-drift-wall-piece",
    name: "Ocean drift resin wall piece",
    price: 2450,
    category: "Wall art",
    addedAt: "2026-10-24",
    soldOut: false,
    salesCount: 0,
    stock: 3,
    art: "art",
    palette: ["#dcebf2", "#a9c7d8", "#6e96ad", "#eff6f8"],
  },
  {
    id: "resin-pigment-set",
    name: "Resin pigment set — 12 colours",
    price: 449,
    category: "Pigments",
    addedAt: "2026-10-22",
    soldOut: false,
    salesCount: 0,
    stock: 10,
    art: "pigment",
    palette: ["#f6e7e9", "#e9bfc5", "#cf8f9a", "#fbf4f5"],
  },
  {
    id: "gold-leaf-flakes",
    name: "Gold leaf flakes — 5 g jar",
    price: 199,
    category: "Embellishments",
    addedAt: "2026-10-19",
    soldOut: false,
    salesCount: 0,
    stock: 18,
    art: "flakes",
    palette: ["#f6ebcb", "#e3c781", "#bf9440", "#fbf7ea"],
  },
  {
    id: "trinket-tray-mould",
    name: "Silicone mould — trinket tray",
    price: 349,
    category: "Moulds",
    addedAt: "2026-10-16",
    soldOut: false,
    salesCount: 0,
    stock: 9,
    art: "mold",
    palette: ["#e5ede3", "#c0d0b9", "#8fa68a", "#f2f6ef"],
  },
  {
    id: "mixing-cups-10",
    name: "Mixing cups — pack of 10",
    price: 89,
    category: "Tools",
    addedAt: "2026-10-12",
    soldOut: false,
    salesCount: 0,
    stock: 30,
    art: "cups",
    palette: ["#e3ebef", "#c4d3db", "#9db2be", "#f2f7f9"],
  },
  {
    id: "jewel-wax-1-6",
    name: "1.6 kg jewel wax",
    price: 799,
    category: "Wax",
    addedAt: "2026-10-09",
    soldOut: false,
    salesCount: 0,
    stock: 6,
    art: "jar",
    palette: ["#f1ece3", "#e2d6c4", "#cbb8a0", "#faf7f1"],
  },
  {
    id: "box-10x10-pack-5",
    name: "10 × 10 inches box — pack of 5",
    price: 145,
    category: "Packaging",
    addedAt: "2026-10-04",
    soldOut: false,
    salesCount: 0,
    stock: 12,
    art: "box",
    palette: ["#ecddc4", "#d8be97", "#b58e5f", "#f7efe3"],
  },
  {
    id: "wicks-pack-10",
    name: "1\" wicks — pack of 10",
    price: 10,
    category: "Wicks",
    addedAt: "2026-09-30",
    soldOut: true,
    salesCount: 0,
    stock: 0,
    art: "wick",
    palette: ["#f4e8d6", "#e5cba6", "#c59a61", "#faf3e8"],
  },
  // --- magazines: 4 made-to-order gallery products from Website/ (one per folder) ---
  ...MAGAZINE_PRODUCTS,
];
