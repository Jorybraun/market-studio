import ResearchCanvas from "../components/research/ResearchCanvas";
import { researchPacket } from "./packet";

export const metadata = { title: "Market Studio · Research packet" };

export default async function ResearchPage() {
  return <ResearchCanvas research={await researchPacket()} />;
}
