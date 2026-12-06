import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

// One folder per post: `src/content/blog/<slug>/index.md`, with its images next to it. The folder
// name is the URL. See `src/content/blog/README.md` for how to write one.
const blog = defineCollection({
  loader: glob({ base: "./src/content/blog", pattern: "*/index.md" }),
  schema: ({ image }) =>
    z
      .strictObject({
        title: z.string().min(1),
        /** Meta description, feed summary and social card text. */
        description: z.string().min(50).max(170),
        /** Day of publication. */
        date: z.coerce.date(),
        /** Day the post's content last changed. Leave it out until that happens. */
        updated: z.coerce.date().nullish(),
        tags: z.array(z.string()).default([]),
        /** Cover image, also cropped for the social card. Without one, the card is `/og.png`. */
        image: image().optional(),
        imageAlt: z.string().optional(),
        /** Thread about the post, on GitHub Discussions or elsewhere. */
        discussion: z.url().nullish(),
        /** Drafts show in `astro dev` and in preview deploys, never in production. */
        draft: z.boolean().default(false),
      })
      .refine((post) => !post.image || post.imageAlt, {
        path: ["imageAlt"],
        message: "describe the cover image in `imageAlt`",
      }),
});

export const collections = { blog };
