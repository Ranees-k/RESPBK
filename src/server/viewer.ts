export type Viewer = {
  sub: string;
  stage: "production" | "preview";
  name: string;
  email: string;
  simulated: boolean;
  kind: "person" | "key";
};
