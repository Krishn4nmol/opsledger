import Console from "@/components/Console";
import { OPS_TODAY } from "@/lib/config";
import { loadSections } from "@/lib/policies";

export default function Page() {
  return <Console sections={loadSections()} today={OPS_TODAY} />;
}
