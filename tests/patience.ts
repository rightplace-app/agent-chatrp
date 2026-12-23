// A picture or a page may take over a second on a busy computer. Waiting longer changes nothing a test asks for.
import { configure } from "@testing-library/react";

configure({ asyncUtilTimeout: 10_000 });
