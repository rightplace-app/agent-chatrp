// Monaco worker imports inside the code-editor UI kit package (the kit inlines them).
declare module "*?worker" {
  const WorkerFactory: new () => Worker;
  export default WorkerFactory;
}
