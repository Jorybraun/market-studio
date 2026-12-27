import Review from "./Review";
import EmployerBoards from "./EmployerBoards";

export default async function SavedReview({
  searchParams,
}: {
  searchParams: Promise<{
    run?: string;
    site?: string;
    boards?: string;
    plan?: string | string[];
  }>;
}) {
  const { run, site, boards, plan } = await searchParams;
  if (boards !== undefined) {
    const id =
      typeof plan === "string" &&
      /^[1-9]\d*$/.test(plan) &&
      Number.isSafeInteger(Number(plan))
        ? Number(plan)
        : undefined;
    return <EmployerBoards plan={id} />;
  }
  return (
    <Review
      key={JSON.stringify([run, site])}
      run={Number(run)}
      site={site ?? ""}
    />
  );
}
