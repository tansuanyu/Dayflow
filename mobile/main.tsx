import { createRoot } from "react-dom/client";
import "@/app/globals.css";
import { installMobileBridge } from "./bridge";
import { MobileApp } from "./MobileApp";

installMobileBridge();

const container = document.getElementById("root");
if (!container) throw new Error("缺少 Dayflow 根节点");
createRoot(container).render(<MobileApp />);
