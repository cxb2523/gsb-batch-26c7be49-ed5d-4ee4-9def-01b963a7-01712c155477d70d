import {
	Brush,
	Evaluator,
	INTERSECTION,
	SUBTRACTION,
} from '../src';
import { BoxGeometry, MeshStandardMaterial } from 'three';

describe( 'Evaluator with useGroups disabled', () => {

	it( 'handles empty results without groups and keeps subsequent requests clean.', () => {

		const evaluator = new Evaluator();
		evaluator.useGroups = false;

		const a = new Brush( new BoxGeometry(), new MeshStandardMaterial() );
		a.position.x = - 5;
		a.updateMatrixWorld();
		const b = new Brush( new BoxGeometry(), new MeshStandardMaterial() );
		b.position.x = 5;
		b.updateMatrixWorld();

		const target = new Brush();
		evaluator.evaluate( a, b, INTERSECTION, target );

		// single implicit group only, nothing drawn
		expect( target.geometry.drawRange.count ).toBe( 0 );
		expect( Array.isArray( target.material ) ).toBe( false );

		// a populated request afterwards on the same target must render correctly
		const a2 = new Brush( new BoxGeometry(), new MeshStandardMaterial() );
		a2.updateMatrixWorld();
		const b2 = new Brush( new BoxGeometry(), new MeshStandardMaterial() );
		b2.position.set( 0.25, 0.25, 0.25 );
		b2.updateMatrixWorld();

		evaluator.evaluate( a2, b2, SUBTRACTION, target );
		expect( target.geometry.drawRange.count ).toBeGreaterThan( 0 );
		expect( target.geometry.groups ).toHaveLength( 1 );
		expect( target.geometry.groups[ 0 ].count ).toBe( target.geometry.drawRange.count );
		expect( Array.isArray( target.material ) ).toBe( false );

	} );

} );
