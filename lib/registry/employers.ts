import { observe } from "./identity";

export type Board = {
  employer: string;
  provider: "Ashby" | "Greenhouse" | "Lever";
  slug: string;
};

// Operator-curated public board identifiers, not legal identities or name matches.
export const boards: Board[] = [
  { employer: "Hebbia", provider: "Ashby", slug: "hebbia-ai" },
  { employer: "Kaluza", provider: "Ashby", slug: "kaluza" },
  { employer: "Cogna", provider: "Ashby", slug: "cogna" },
  { employer: "STRATOS", provider: "Ashby", slug: "stratos" },
  { employer: "Cosine", provider: "Ashby", slug: "cosine" },
  { employer: "Monzo", provider: "Greenhouse", slug: "monzo" },
  { employer: "Palantir", provider: "Lever", slug: "palantir" },
];

export function boardKey(board: Board) {
  return board.provider + ":" + board.slug;
}

export function boardUrl({ provider, slug }: Board) {
  if (provider === "Ashby")
    return "https://api.ashbyhq.com/posting-api/job-board/" + slug;
  if (provider === "Greenhouse")
    return (
      "https://boards-api.greenhouse.io/v1/boards/" +
      slug +
      "/jobs?content=true"
    );
  return "https://api.lever.co/v0/postings/" + slug + "?mode=json";
}

export function employerAccount(
  board: Board,
  document: number,
  observed: string,
) {
  const identity = observe(
    {
      document,
      observed,
      name: board.employer,
      url: boardUrl(board),
      number: "",
      basis: "number on page",
      status: "",
      sic: "",
      region: "",
      excerpt: "",
    },
    observed,
  );
  return {
    key: boardKey(board),
    name: board.employer,
    registryId: identity.accountId,
    identity: identity.disposition,
  };
}
