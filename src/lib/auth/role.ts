/** Better Auth's `role` may list several, as "user,admin". */
export const isAdmin = (role: string | null | undefined) => !!role?.split(",").includes("admin");
