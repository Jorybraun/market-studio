import Review from "./Review";

export default async function SavedReview({
  searchParams,
}: {
  searchParams: Promise<{ run?: string; site?: string }>;
}) {
  const { run, site } = await searchParams;
  return (
    <Review
      key={JSON.stringify([run, site])}
      run={Number(run)}
      site={site ?? ""}
    />
  );
}
