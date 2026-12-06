import type { ComponentPropsWithRef } from "react";
import { getResponsiveEventImageSrcSet, getResponsiveEventImageUrl, type ResponsiveImageWidth } from "@/lib/images/responsive-image-url";

type ResponsiveEventImageProps = Omit<ComponentPropsWithRef<"img">, "src" | "srcSet" | "sizes"> & {
  src: string;
  alt: string;
  sizes: string;
  fill?: boolean;
  priority?: boolean;
  version?: string | number;
  media?: string;
  maxWidth?: ResponsiveImageWidth;
};

const transparentPixel = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

// The event proxy owns its finite width set and format negotiation. Native
// srcset lets browsers choose for their actual slot and DPR without a second
// image optimizer or allowing arbitrary remote transformation URLs.
export function ResponsiveEventImage({
  src, sizes, fill, priority = false, version, media, maxWidth, style, loading, decoding = "async", fetchPriority, ...props
}: ResponsiveEventImageProps) {
  const srcSet = getResponsiveEventImageSrcSet(src, version, maxWidth);
  const fallbackWidth = maxWidth === undefined || maxWidth > 768 ? 768 : maxWidth;
  const image = (
    // eslint-disable-next-line @next/next/no-img-element -- First-party bounded image derivatives provide srcset directly.
    <img
      {...props}
      alt={props.alt}
      decoding={decoding}
      fetchPriority={fetchPriority ?? (priority ? "high" : undefined)}
      height={fill ? undefined : props.height}
      loading={priority ? "eager" : loading ?? "lazy"}
      sizes={!media && srcSet ? sizes : undefined}
      src={media ? transparentPixel : getResponsiveEventImageUrl(src, fallbackWidth, version) ?? src}
      srcSet={media ? undefined : srcSet}
      style={fill ? { position: "absolute", height: "100%", width: "100%", inset: 0, ...style } : style}
      width={fill ? undefined : props.width}
    />
  );
  // CSS-hidden images can still load in WebKit. Let the browser select the
  // source before any network request and use an inline pixel otherwise.
  return media ? <picture><source media={media} sizes={srcSet ? sizes : undefined} srcSet={srcSet ?? src} />{image}</picture> : image;
}
