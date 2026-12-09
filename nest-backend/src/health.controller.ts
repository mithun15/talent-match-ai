import { Controller, Get } from "@nestjs/common";

// Liveness probe for the load balancer. Served at /healthz, outside the /api prefix.
@Controller("healthz")
export class HealthController {
  @Get()
  check(): { status: string } {
    return { status: "ok" };
  }
}
