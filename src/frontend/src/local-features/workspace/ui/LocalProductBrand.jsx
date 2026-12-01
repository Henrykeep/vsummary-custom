import { BookOpenText } from "lucide-react";

export const LOCAL_PRODUCT_NAME = "cookie";

export function LocalProductBrand() {
  return <>
    <span className="workspace-product-symbol" aria-hidden="true"><BookOpenText size={16} strokeWidth={1.65} /></span>
    <span className="workspace-product-name">{LOCAL_PRODUCT_NAME}</span>
  </>;
}
