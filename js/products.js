// Craftopia catalogue: the four real made-to-order magazine products.
//
// Each folder under Website/ is ONE product. Every photo inside a folder is a
// gallery sample of that product; the first image is the card cover.
//
// To change the catalogue, edit MAGAZINE_GROUPS below and re-run the seed:
//   cd worker && npm run seed
//
// Fields:
//   id          unique kebab-case product id
//   name        shown on cards and the product page
//   price       number, in rupees
//   category    "Magazines"
//   subCategory / subSlug  power the Magazines filters and ?sub= routes
//   addedAt     YYYY-MM-DD; used by the Newest sort
//   madeToOrder true: no stock field, never sold out, never decremented
//   image       first gallery image (card cover)
//   images      every sample image for the product page gallery
//   palette     4 colours for the card's resin-pour background
//   art         line icon fallback (magazine)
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

export const PRODUCTS = [...MAGAZINE_PRODUCTS];
