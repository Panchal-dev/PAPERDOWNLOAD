// Canonical route definitions.
// Pages build hrefs from here so renames only touch one file.

export const ROUTES_CONFIG = {
  home: "/",
  howToUse: "/how-to-use",
  api: {
    papers: (course: string, subject: string) => `/api/papers/${course}/${subject}`,
    pdf: (course: string, subject: string, session: string) =>
      `/api/pdf/${course}/${subject}/${session}`,
  },
} as const;
