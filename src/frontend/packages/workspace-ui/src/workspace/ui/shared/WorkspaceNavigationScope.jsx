import { createContext, useContext } from "react";

const NavigationScope = createContext(null);

export function WorkspaceNavigationScope({ value, children }) {
  return <NavigationScope.Provider value={value}>{children}</NavigationScope.Provider>;
}

export function useWorkspaceNavigationScope() {
  return useContext(NavigationScope);
}
