/**
 * Port Allocation Manager
 * Manages a pool of available ports for VNC and noVNC services
 */

class PortAllocator {
  constructor(startPort, endPort) {
    this.startPort = startPort;
    this.endPort = endPort;
    this.allocatedPorts = new Set();
    this.portAssignments = new Map(); // browserId → { vncPort, noVncPort }
  }

  /**
   * Allocate a pair of ports for a browser
   * @param {string} browserId - Browser identifier
   * @returns {{ vncPort: number, noVncPort: number }}
   */
  allocate(browserId) {
    if (this.portAssignments.has(browserId)) {
      throw new Error(`Ports already allocated for browser ${browserId}`);
    }

    const vncPort = this.findFreePort();
    if (!vncPort) {
      throw new Error('No free VNC ports available');
    }

    const noVncPort = this.findFreePort();
    if (!noVncPort) {
      this.allocatedPorts.delete(vncPort); // Release VNC port
      throw new Error('No free noVNC ports available');
    }

    this.allocatedPorts.add(vncPort);
    this.allocatedPorts.add(noVncPort);

    const allocation = { vncPort, noVncPort };
    this.portAssignments.set(browserId, allocation);

    console.log(`✓ Allocated ports for ${browserId}: VNC=${vncPort}, noVNC=${noVncPort}`);
    return allocation;
  }

  /**
   * Release ports when browser is closed
   * @param {string} browserId - Browser identifier
   */
  release(browserId) {
    const allocation = this.portAssignments.get(browserId);
    if (!allocation) {
      console.warn(`No port allocation found for browser ${browserId}`);
      return;
    }

    this.allocatedPorts.delete(allocation.vncPort);
    this.allocatedPorts.delete(allocation.noVncPort);
    this.portAssignments.delete(browserId);

    console.log(`✓ Released ports for ${browserId}: VNC=${allocation.vncPort}, noVNC=${allocation.noVncPort}`);
  }

  /**
   * Get port allocation for a browser
   * @param {string} browserId - Browser identifier
   * @returns {{ vncPort: number, noVncPort: number } | null}
   */
  get(browserId) {
    return this.portAssignments.get(browserId) || null;
  }

  /**
   * Find the next available port
   * @returns {number | null}
   */
  findFreePort() {
    for (let port = this.startPort; port <= this.endPort; port++) {
      if (!this.allocatedPorts.has(port)) {
        return port;
      }
    }
    return null;
  }

  /**
   * Get statistics about port usage
   * @returns {{ total: number, allocated: number, available: number }}
   */
  getStats() {
    const total = this.endPort - this.startPort + 1;
    const allocated = this.allocatedPorts.size;
    const available = total - allocated;

    return { total, allocated, available };
  }

  /**
   * List all active allocations
   * @returns {Array<{ browserId: string, vncPort: number, noVncPort: number }>}
   */
  listAllocations() {
    return Array.from(this.portAssignments.entries()).map(([browserId, ports]) => ({
      browserId,
      ...ports
    }));
  }
}

// Singleton instance
// VNC ports: 5901-5950 (50 browsers max)
// noVNC ports: 8101-8150 (50 browsers max)
export const portAllocator = new PortAllocator(5901, 5950);
export const noVncPortAllocator = new PortAllocator(8101, 8150);

// Combined allocator that manages both
export function allocatePorts(browserId) {
  const vncPort = portAllocator.findFreePort();
  const noVncPort = noVncPortAllocator.findFreePort();

  if (!vncPort || !noVncPort) {
    throw new Error('No free ports available for VNC services');
  }

  portAllocator.allocatedPorts.add(vncPort);
  noVncPortAllocator.allocatedPorts.add(noVncPort);

  const allocation = { vncPort, noVncPort };
  portAllocator.portAssignments.set(browserId, allocation);
  noVncPortAllocator.portAssignments.set(browserId, allocation);

  console.log(`✓ Allocated ports for ${browserId}: VNC=${vncPort}, noVNC=${noVncPort}`);
  return allocation;
}

export function releasePorts(browserId) {
  const allocation = portAllocator.portAssignments.get(browserId);
  if (allocation) {
    portAllocator.allocatedPorts.delete(allocation.vncPort);
    noVncPortAllocator.allocatedPorts.delete(allocation.noVncPort);
    portAllocator.portAssignments.delete(browserId);
    noVncPortAllocator.portAssignments.delete(browserId);

    console.log(`✓ Released ports for ${browserId}: VNC=${allocation.vncPort}, noVNC=${allocation.noVncPort}`);
  }
}

export function getPortsForBrowser(browserId) {
  return portAllocator.portAssignments.get(browserId) || null;
}
