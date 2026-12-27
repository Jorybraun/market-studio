import Review from "./Review";
import EmployerBoards from "./EmployerBoards";

export default async function SavedReview({
  searchParams,
}: {
  searchParams: Promise<{ run?: string; site?: string; boards?: string }>;
}) {
  const { run, site, boards } = await searchParams;
  if (boards !== undefined) return <EmployerBoards />;
  return (
    <Review
      key={JSON.stringify([run, site])}
      run={Number(run)}
      site={site ?? ""}
    />
  );
}
