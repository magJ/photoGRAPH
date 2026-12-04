/**
 * One icon language for the whole app: Lucide (ISC) outline icons at a 1.75 stroke, plus a few
 * custom glyphs drawn on the same 24px grid with the same stroke and round caps/joins.
 */
import type { SVGProps } from "react";
import {
  Aperture,
  Ban,
  Building2,
  Camera,
  CarFront,
  Earth,
  FileText,
  Flower2,
  Frame,
  GalleryHorizontalEnd,
  Ghost,
  Hourglass,
  Images,
  Landmark,
  Link2,
  Luggage,
  MapPin,
  Moon,
  Mountain,
  Network,
  PartyPopper,
  PawPrint,
  Plane,
  Repeat,
  Rewind,
  ScanFace,
  Search,
  Smartphone,
  SquareUserRound,
  Sunset,
  Tags,
  Trophy,
  Users,
  Utensils,
  Waves,
  Waypoints,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";

export const STROKE = 1.75;

type IconComponent = LucideIcon | ((p: SVGProps<SVGSVGElement> & { size?: number }) => JSX.Element);

function custom(paths: JSX.Element) {
  return function CustomIcon({ size = 24, strokeWidth = STROKE, ...rest }: SVGProps<SVGSVGElement> & { size?: number }) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...rest}>
        {paths}
      </svg>
    );
  };
}

/** photoGRAPH's mark: three photo frames joined as a graph. */
export const GraphPhotos = custom(
  <>
    <rect x="2.5" y="3" width="7" height="6" rx="1.5" />
    <rect x="14.5" y="3" width="7" height="6" rx="1.5" />
    <rect x="8.5" y="15" width="7" height="6" rx="1.5" />
    <path d="M9.5 6h5M7.5 9l3 6M16.5 9l-3 6" />
  </>,
);

/** Panorama: a wide frame with a horizon. */
export const Panorama = custom(
  <>
    <path d="M2.5 7.5c6.3-1.6 12.7-1.6 19 0v9c-6.3-1.6-12.7-1.6-19 0z" />
    <path d="m6 15 3.5-3.5 2.5 2.5 2-2 4 3.5" />
  </>,
);

export const NAV_ICONS = { library: Images, collections: GalleryHorizontalEnd, search: Search } satisfies Record<string, IconComponent>;

export const SECTION_ICONS = {
  people: Users,
  trips: Plane,
  places: MapPin,
  categories: Tags,
  media: Aperture,
} satisfies Record<string, IconComponent>;

export const CATEGORY_ICONS: Record<string, IconComponent> = {
  "Food & Drink": Utensils,
  Animals: PawPrint,
  Nature: Mountain,
  "Beach & Water": Waves,
  "Sunsets & Sky": Sunset,
  "City & Streets": Building2,
  Buildings: Landmark,
  "Art & Museums": Frame,
  "Flowers & Plants": Flower2,
  Night: Moon,
  Celebrations: PartyPopper,
  "Sports & Play": Trophy,
  Travel: Luggage,
  Vehicles: CarFront,
};

export const MEDIA_ICONS: Record<string, IconComponent> = {
  Selfies: SquareUserRound,
  Panoramas: Panorama,
  Screenshots: Smartphone,
  Documents: FileText,
};

export const QUESTION_ICONS: Record<string, IconComponent> = {
  "present-not-pictured": Ghost,
  "who-took-this": Camera,
  "what-happened-before": Rewind,
  bridges: Waypoints,
  "social-graph": Network,
  traditions: Repeat,
  "near-here-with-them": MapPin,
  "how-connected": Link2,
  "places-never-with": Ban,
  "trip-roster": Luggage,
  "find-face": ScanFace,
  reunions: Hourglass,
  world: Earth,
};

/** Render an icon from a registry with the shared stroke. */
export function Ico({ icon: I, size = 18, ...rest }: { icon?: IconComponent; size?: number } & Omit<LucideProps, "ref">) {
  if (!I) return null;
  return <I size={size} strokeWidth={STROKE} aria-hidden {...(rest as object)} />;
}
