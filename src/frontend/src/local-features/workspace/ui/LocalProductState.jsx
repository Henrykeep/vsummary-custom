import { WorkspaceStateBlock } from "@alpha03123/vsummary-workspace-ui";
import { LocalProductBrand } from "./LocalProductBrand";

export function LocalProductState(properties) {
  return <main className="flex min-h-dvh flex-col bg-canvas p-4 text-body">
    <div className="workspace-product-home self-start"><LocalProductBrand /></div>
    <WorkspaceStateBlock {...properties} />
  </main>;
}
