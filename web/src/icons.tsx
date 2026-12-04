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

/**
 * The photoGRAPH mark (web/public/brand/photoGRAPH-mark.svg) inline, so its ink follows the
 * theme (currentColor) and its highlights use the app accent.
 */
export function Logo({ size = 28, title = "photoGRAPH" }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={(size * 88) / 104} viewBox="8 17 104 88" role="img" aria-label={title} className="logo">
      <g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <path strokeWidth="6" d="M14 42 a10 10 0 0 1 10 -10 h16 l6 -9 h28 l6 9 h16 a10 10 0 0 1 10 10 v46 a10 10 0 0 1 -10 10 h-72 a10 10 0 0 1 -10 -10 z" />
        <g strokeWidth="3">
          <line x1="69.84" y1="58.71" x2="89" y2="48" />
          <line x1="70.45" y1="74.1" x2="92" y2="84" />
          <line x1="41.34" y1="56.88" x2="28" y2="47" />
          <line x1="41.67" y1="77.55" x2="31" y2="86" />
          <line x1="57.79" y1="50.23" x2="60" y2="37" />
          <line x1="89" y1="48" x2="92" y2="84" />
          <line x1="28" y1="47" x2="60" y2="37" />
        </g>
        <circle strokeWidth="5" cx="55" cy="67" r="17" />
      </g>
      <g fill="var(--accent)">
        <circle cx="55" cy="67" r="5.5" />
        <circle cx="89" cy="48" r="6" />
      </g>
      <g fill="currentColor">
        <circle cx="92" cy="84" r="3.5" />
        <circle cx="28" cy="47" r="4.5" />
        <circle cx="31" cy="86" r="3" />
        <circle cx="60" cy="37" r="3.5" />
      </g>
    </svg>
  );
}
